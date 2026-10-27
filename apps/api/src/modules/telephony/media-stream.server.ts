import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';

import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { WebSocketServer } from 'ws';
import type { RawData, WebSocket } from 'ws';

import { CallStreamingService, MediaSocket } from './services/call-streaming.service';
import { MEDIA_STREAM_PATH, MEDIA_STREAM_TOKEN_ENV } from './media-stream.constants';
import { decodeMediaFrame, SUPPORTED_ENCODINGS } from './media-audio-codec';
import { attachWebSocketUpgrade, upgradeRequestPath } from './ws-upgrade';
import type { UpgradeListener } from './ws-upgrade';

export { upgradeRequestPath };

/** The upgrade header Telnyx sets when `stream_auth_token` was configured. */
export const MEDIA_STREAM_AUTH_HEADER = 'x-telnyx-streaming-auth-token';

/** Audio format Telnyx reports for the inbound track in a `start` frame. */
export interface TelnyxMediaFormat {
  encoding?: string;
  sample_rate?: number;
  channels?: number;
}

/** The subset of a Telnyx media-streaming frame this server reads. */
export interface TelnyxStreamFrame {
  event?: string;
  stream_id?: string;
  start?: {
    call_control_id?: string;
    media_format?: TelnyxMediaFormat;
  };
  media?: {
    payload?: string;
    track?: string;
    chunk?: string;
  };
  stop?: {
    call_control_id?: string;
  };
}

/**
 * Parses one raw WebSocket message into a Telnyx frame. Returns `null` for any
 * message that is not a JSON object, so a malformed frame is dropped rather than
 * throwing inside a socket callback.
 */
export function parseTelnyxFrame(raw: RawData | string): TelnyxStreamFrame | null {
  try {
    const text = typeof raw === 'string' ? raw : raw.toString();
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }
    return parsed as TelnyxStreamFrame;
  } catch {
    return null;
  }
}

/** Constant-time string comparison so a token cannot be guessed byte by byte. */
export function safeTokenEquals(provided: string, expected: string): boolean {
  const left = Buffer.from(provided, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}

/**
 * The `MediaSocket` implementation backed by one Telnyx WebSocket.
 *
 * `onMessage` stores the handler {@link CallStreamingService} registers;
 * `deliver` — called by the server once a `media` frame is decoded — invokes it.
 * This is the seam that lets the streaming service be tested with a fake socket.
 */
export class WebSocketMediaSocket implements MediaSocket {
  private handler: ((data: Buffer | string) => void) | null = null;

  constructor(private readonly socket: WebSocket) {}

  send(payload: string): void {
    if (this.socket.readyState === this.socket.OPEN) {
      this.socket.send(payload);
    }
  }

  close(): void {
    try {
      this.socket.close();
    } catch {
      // Closing a socket that is already closed is not an error.
    }
  }

  onMessage(handler: (data: Buffer | string) => void): void {
    this.handler = handler;
  }

  /** Delivers one decoded chunk to the handler the streaming service bound. */
  deliver(chunk: Buffer): void {
    this.handler?.(chunk);
  }
}

interface ConnectionState {
  callControlId: string | null;
  transport: WebSocketMediaSocket | null;
  /** `media_format.encoding` from the `start` frame, upper-cased. */
  encoding: string;
  /** `media_format.sample_rate` from the `start` frame, in Hz. */
  sampleRate: number;
}

/**
 * Spec 005 RF-1: the media WebSocket server Task 1 deliberately left out when it
 * declared the {@link MediaSocket} seam.
 *
 * It owns a `ws` server bound to the existing HTTP server at
 * {@link MEDIA_STREAM_PATH}, so it shares the API port and, behind the AWS ALB,
 * the same target group. It is deliberately **not** a Nest `@WebSocketGateway`:
 * the gateway path forces the default Socket.IO adapter to be resolvable at boot
 * (a dependency this app does not otherwise need), and every e2e suite boots
 * `AppModule` without configuring an adapter. Owning the upgrade hook directly
 * keeps the transport self-contained.
 *
 * Telnyx opens this socket because `TelnyxCallControlService.startStreaming`
 * asked it to. This class owns one concern: turning Telnyx's JSON frames into the
 * canonical 16-bit PCM `Buffer` chunks {@link CallStreamingService} republishes as
 * `call:frame` events. It normalizes the transport encoding (G.711 -> PCM) but
 * never interprets the signal itself, and never owns the call lifecycle.
 *
 * Frames handled (media streaming v1):
 *   - `start`  - binds a session via `start.call_control_id`, and records the
 *     `media_format` so `media` payloads can be decoded.
 *   - `media`  - `media.payload` is base64 of a raw RTP payload; decoded here to
 *     16-bit PCM at 16 kHz by {@link decodeMediaFrame}.
 *   - `stop`   - lifecycle only; the hangup webhook releases the session.
 *   - `connected`, `dtmf`, `mark`, `error` - no audio for the gate.
 */
@Injectable()
export class MediaStreamServer implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(MediaStreamServer.name);
  private readonly connections = new Map<WebSocket, ConnectionState>();
  private server: WebSocketServer | null = null;
  private httpServer: HttpServer | null = null;
  private upgradeListener: UpgradeListener | null = null;

  constructor(
    private readonly streaming: CallStreamingService,
    private readonly config: ConfigService,
    private readonly httpAdapterHost: HttpAdapterHost,
  ) {}

  get activeConnectionCount(): number {
    return this.connections.size;
  }

  onApplicationBootstrap(): void {
    const httpServer = this.httpAdapterHost.httpAdapter?.getHttpServer?.() as
      | HttpServer
      | undefined;
    if (!httpServer) {
      // Never expected in production (the HTTP server is built in the framework
      // constructor); logged rather than thrown so a boot is not blocked.
      this.logger.error('No HTTP server available; the media WebSocket was not started.');
      return;
    }

    this.httpServer = httpServer;
    this.server = new WebSocketServer({ noServer: true });
    this.server.on('connection', (socket, request) =>
      this.handleConnection(socket, request),
    );
    // The upgrade hook is ours because no Nest WsAdapter is registered: claim the
    // media path only, and leave any other upgrade to another handler untouched.
    this.upgradeListener = attachWebSocketUpgrade(httpServer, this.server, {
      path: MEDIA_STREAM_PATH,
    });
    this.logger.log(`Media WebSocket listening on ${MEDIA_STREAM_PATH}.`);
  }

  onModuleDestroy(): void {
    for (const socket of this.connections.keys()) {
      try {
        socket.terminate();
      } catch {
        // The socket is already gone.
      }
    }
    this.connections.clear();
    if (this.upgradeListener) {
      this.httpServer?.off('upgrade', this.upgradeListener);
      this.upgradeListener = null;
    }
    this.server?.close();
    this.server = null;
    this.httpServer = null;
  }

  handleConnection(socket: WebSocket, request: IncomingMessage): void {
    if (!this.isAuthorized(request)) {
      this.logger.warn('Rejected an unauthenticated media WebSocket connection.');
      socket.close(4401, 'unauthorized');
      return;
    }

    this.connections.set(socket, {
      callControlId: null,
      transport: null,
      // Telnyx's documented default when the format is not yet known.
      encoding: 'PCMU',
      sampleRate: 8000,
    });
    socket.on('message', (raw: RawData) => this.onFrame(socket, raw));
    this.logger.debug('Telnyx media WebSocket connected.');
  }

  handleDisconnect(socket: WebSocket): void {
    // The call lifecycle is owned by the Call Control webhook, not this socket: a
    // dropped media transport is treated as silence by the gate (RF-7) and the
    // `call.hangup` webhook finalises the session. Tearing the session down here
    // would misclassify a transient transport drop as a caller abandonment.
    this.connections.delete(socket);
  }

  private onFrame(socket: WebSocket, raw: RawData): void {
    const state = this.connections.get(socket);
    if (!state) {
      return;
    }

    const frame = parseTelnyxFrame(raw);
    if (!frame?.event) {
      return;
    }

    switch (frame.event) {
      case 'start':
        this.onStart(socket, state, frame);
        break;
      case 'media':
        this.onMedia(state, frame);
        break;
      case 'stop':
        // Lifecycle only: the hangup webhook releases the session.
        this.logger.debug(`Media stream stopped for ${frame.stream_id ?? 'an unknown stream'}.`);
        break;
      default:
        // `connected`, `dtmf`, `mark`, and `error` carry no frame for the gate.
        break;
    }
  }

  private onStart(socket: WebSocket, state: ConnectionState, frame: TelnyxStreamFrame): void {
    const callControlId = frame.start?.call_control_id;
    if (!callControlId) {
      this.logger.warn('Ignored a media `start` frame without a call_control_id.');
      return;
    }

    this.noteFormat(state, frame.start?.media_format);

    const transport = new WebSocketMediaSocket(socket);
    state.callControlId = callControlId;
    state.transport = transport;
    // A session that was never started (unknown or unanswered call) is closed by
    // the service rather than resurrected (RF-7).
    this.streaming.attachSocket(callControlId, transport);
    this.logger.log(`Media stream attached to call ${callControlId}.`);
  }

  private onMedia(state: ConnectionState, frame: TelnyxStreamFrame): void {
    if (!state.transport) {
      // A `media` frame before `start` has no session to bind to (RF-7).
      return;
    }

    const payload = frame.media?.payload;
    if (!payload) {
      // RF-7: a missing payload is a dropped chunk, which reads as silence.
      state.transport.deliver(Buffer.alloc(0));
      return;
    }

    // Decode the stream's codec (G.711 in practice) to canonical 16 kHz PCM, so
    // every downstream frame is in the format the DSP decodes. An unsupported
    // codec decodes to an empty buffer, which the gate reads as silence.
    state.transport.deliver(
      decodeMediaFrame(state.encoding, state.sampleRate, Buffer.from(payload, 'base64')),
    );
  }

  /**
   * Records the stream's codec so `media` payloads can be decoded, and reports a
   * codec the DSP cannot decode.
   *
   * Inbound PSTN media is G.711 (PCMU/PCMA at 8 kHz): Telnyx only transcodes
   * between those two, so `stream_codec: 'L16'` is not honoured and the call's
   * own codec is streamed instead. {@link decodeMediaFrame} handles PCMU, PCMA
   * and L16; anything else (G.722, OPUS, AMR-WB) is reported loudly and decoded
   * to silence rather than scored as noise.
   */
  private noteFormat(state: ConnectionState, format?: TelnyxMediaFormat): void {
    state.encoding = (format?.encoding ?? 'PCMU').toUpperCase();
    state.sampleRate = format?.sample_rate ?? 8000;

    if (!SUPPORTED_ENCODINGS.has(state.encoding)) {
      this.logger.error(
        `Media arrived as ${state.encoding} @ ${state.sampleRate}Hz; ` +
          'the silence gate can only decode PCMU, PCMA and L16, so frames are ' +
          'treated as silence.',
      );
    }
  }

  private isAuthorized(request: IncomingMessage): boolean {
    const expected = this.config.get<string>(MEDIA_STREAM_TOKEN_ENV);
    if (!expected) {
      // No secret configured: the unguessable public URL is the only access
      // control. Logged so an unset value is visible rather than silent.
      this.logger.warn(
        `${MEDIA_STREAM_TOKEN_ENV} is not set; the media WebSocket accepts unauthenticated connections.`,
      );
      return true;
    }

    const header = request.headers[MEDIA_STREAM_AUTH_HEADER];
    const provided = Array.isArray(header) ? header[0] : header;
    return typeof provided === 'string' && safeTokenEquals(provided, expected);
  }
}
