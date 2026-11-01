import type { IncomingMessage, Server as HttpServer } from 'node:http';

import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';

import {
  ACCESS_TOKEN_TYPE,
  JWT_CLOCK_TOLERANCE_SECONDS,
} from '../auth/strategies/jwt.strategy';
import type { AccessTokenPayload } from '../auth/strategies/jwt.strategy';
import { REALTIME_PATH } from './realtime.constants';
import { attachWebSocketUpgrade } from './ws-upgrade';
import type { UpgradeListener } from './ws-upgrade';
import type {
  TakeoverSignal,
  TakeoverSignalPort,
} from './services/takeover-notification.service';
import type { ScreeningUpdatePayload } from '@moshimoshi/shared';
import type { CallerIdentity } from '@moshimoshi/shared';

/**
 * The frame the client receives when a screened call becomes available to take
 * over.
 *
 * The `type` and field names are deliberately identical to the FCM data payload
 * built by {@link BuildTakeoverPushPayload} and to the mobile
 * `ActiveCallTakeoverPayload`. One shape means the app parses a socket frame and
 * a push with the same code, so the two channels cannot drift.
 */
export interface TakeoverAvailableFrame {
  type: 'active_call_takeover';
  callControlId: string;
  callerNumber: string;
  startedAtMs: number;
  /** Spec 018: advisory name comparison result. */
  nameMatch?: 'MATCH' | 'MISMATCH' | 'UNKNOWN';
  /** Spec 016: carrier, line type and preventive risk. */
  callerIdentity?: CallerIdentity;
  /** Spec 009 RF-8: epoch milliseconds at which the offer expires. */
  deadlineAtMs?: number;
}

/**
 * Spec 014 RF-8/RF-9, Spec 018 RF-15: the offer is over before the user decided.
 *
 * Carries only the id and a reason, so the device can dismiss the surface it is
 * showing without learning anything about the call's verdict.
 */
export interface OfferWithdrawnFrame {
  type: 'offer_withdrawn';
  callControlId: string;
  reason: string;
}

/** Mapped from a {@link TakeoverSignal}; `userId` is routing, not client data. */
export function toTakeoverFrame(signal: TakeoverSignal): TakeoverAvailableFrame {
  return {
    type: 'active_call_takeover',
    callControlId: signal.callControlId,
    callerNumber: signal.callerNumber,
    startedAtMs: signal.startedAtMs,
    ...(signal.nameMatch ? { nameMatch: signal.nameMatch } : {}),
    ...(signal.callerIdentity ? { callerIdentity: signal.callerIdentity } : {}),
    ...(signal.deadlineAtMs ? { deadlineAtMs: signal.deadlineAtMs } : {}),
  };
}

/** Extracts the token from an `Authorization: Bearer <token>` header. */
export function bearerToken(header?: string | string[]): string | null {
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string') {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(value.trim());
  return match ? match[1].trim() : null;
}

/** The signed access-token claims, plus the `exp` this server enforces. */
interface RealtimeTokenPayload extends AccessTokenPayload {
  exp?: number;
}

interface RealtimeConnection {
  userId: number;
  /** Wall-clock instant the presented access token expires. */
  expiresAtMs: number;
  /**
   * Liveness flag for the keepalive sweep. Set to true on connect and on every
   * `pong`; cleared when a ping is sent, so a socket that never answers is
   * terminated on the following tick.
   */
  isAlive: boolean;
}

/** How often expired sockets are swept. The token TTL is 15 minutes. */
export const SESSION_SWEEP_INTERVAL_MS = 60_000;

/**
 * Keepalive interval, deliberately below every idle timeout on the path.
 *
 * A silent WebSocket carries no application frames, so anything between the
 * phone and the API treats it as dead and closes it: Cloudflare quick tunnels
 * cut idle connections at ~100 s, and an AWS ALB's idle timeout defaults to 60 s
 * (configurable to 4000 s). Without a heartbeat the channel is dropped and the
 * client reconnects on `onclose`, which is why a short-lived development tunnel
 * logs a fresh `Realtime client connected` roughly every two minutes. 30 s keeps
 * the socket warm under the strictest of those limits, and is cheap: one tiny
 * control frame per connection per interval.
 *
 * Protocol-level pings are answered by the client automatically — RFC 6455
 * requires it, and React Native's WebSocket does it — so no mobile change is
 * needed for this to work.
 */
export const HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Spec 008 RF-1: the per-user realtime channel (`TakeoverSignalPort`).
 *
 * ## Why a route on the existing port, not a second server
 *
 * It shares the API's HTTP port at {@link REALTIME_PATH}, so the AWS ALB routes
 * it to the same target group as the rest of the API and `/media`. It is
 * deliberately **not** a Nest `@WebSocketGateway` for the same reason as
 * `MediaStreamServer`: the gateway path forces the default Socket.IO adapter to
 * resolve at boot, and every e2e suite boots `AppModule` without one.
 *
 * ## Delivery, not broadcast
 *
 * Telnyx's own call event stream is not user-scoped (see the note it replaces in
 * `telephony-default-ports.ts`), so this server keeps its own registry keyed by
 * `userId` and sends a signal to exactly one user's sockets. A caller's number is
 * never delivered to any other account.
 *
 * ## Auth
 *
 * The upgrade must carry `Authorization: Bearer <access token>`; the access
 * token is the same HS256 credential the REST API uses, verified with the shared
 * secret and the access-token `tokenType`, so a refresh token cannot open a
 * channel. An unauthenticated upgrade is refused with `401` before any state is
 * created. The socket is closed once the token's `exp` passes, so a channel
 * cannot outlive its credential; the client reconnects with a fresh token.
 *
 * ## Keepalive
 *
 * {@link HEARTBEAT_INTERVAL_MS} explains why a connection is not a "set and
 * forget" resource: an idle socket is reclaimed by the proxy in front of the API
 * unless something keeps writing to it. The server pings each connection and
 * terminates anything that does not pong back, so a half-open socket left behind
 * by a phone that lost Wi-Fi is also reaped rather than lingering until its token
 * expires.
 */
@Injectable()
export class RealtimeServer implements TakeoverSignalPort, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RealtimeServer.name);
  private readonly connections = new Map<WebSocket, RealtimeConnection>();
  private readonly byUser = new Map<number, Set<WebSocket>>();
  // Identity resolved during the upgrade gate, consumed by the connection
  // handler. `ws` passes the same request object to both, so a WeakMap keyed by
  // it avoids re-verifying the token.
  private readonly pending = new WeakMap<IncomingMessage, RealtimeConnection>();
  private server: WebSocketServer | null = null;
  private httpServer: HttpServer | null = null;
  private upgradeListener: UpgradeListener | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly jwtService: JwtService,
    private readonly httpAdapterHost: HttpAdapterHost,
  ) {}

  get activeConnectionCount(): number {
    return this.connections.size;
  }

  connectionCountFor(userId: number): number {
    return this.byUser.get(userId)?.size ?? 0;
  }

  onApplicationBootstrap(): void {
    const httpServer = this.httpAdapterHost.httpAdapter?.getHttpServer?.() as
      | HttpServer
      | undefined;
    if (!httpServer) {
      // Never expected in production and logged rather than thrown so boot is
      // not blocked; the API still serves REST without the realtime channel.
      this.logger.error('No HTTP server available; the realtime WebSocket was not started.');
      return;
    }

    this.httpServer = httpServer;
    this.server = new WebSocketServer({ noServer: true });
    this.server.on('connection', (socket, request) => this.onConnection(socket, request));

    this.upgradeListener = attachWebSocketUpgrade(httpServer, this.server, {
      path: REALTIME_PATH,
      authorize: (request) => this.authorize(request),
    });

    this.sweepTimer = setInterval(
      () => this.closeExpiredConnections(Date.now()),
      SESSION_SWEEP_INTERVAL_MS,
    );
    this.sweepTimer.unref?.();

    this.heartbeatTimer = setInterval(
      () => this.pingAliveConnections(),
      HEARTBEAT_INTERVAL_MS,
    );
    this.heartbeatTimer.unref?.();
    this.logger.log(`Realtime WebSocket listening on ${REALTIME_PATH}.`);
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    for (const socket of this.connections.keys()) {
      try {
        socket.terminate();
      } catch {
        // The socket is already gone.
      }
    }
    this.connections.clear();
    this.byUser.clear();

    if (this.upgradeListener) {
      this.httpServer?.off('upgrade', this.upgradeListener);
      this.upgradeListener = null;
    }
    this.server?.close();
    this.server = null;
    this.httpServer = null;
  }

  /**
   * RF-1 foreground fast path. Returns true when at least one of the user's
   * sockets accepted the frame, so {@link TakeoverNotificationService} can report
   * `signalled` honestly instead of assuming success.
   */
  async emitTakeoverAvailable(signal: TakeoverSignal): Promise<boolean> {
    const sockets = this.byUser.get(signal.userId);
    if (!sockets || sockets.size === 0) {
      return false;
    }

    const frame = JSON.stringify(toTakeoverFrame(signal));
    let delivered = false;
    for (const socket of sockets) {
      if (socket.readyState === socket.OPEN) {
        try {
          socket.send(frame);
          delivered = true;
        } catch (error) {
          this.logger.warn(
            `Failed to signal user ${signal.userId}: ${(error as Error).message}`,
          );
        }
      }
    }
    return delivered;
  }

  /**
   * Spec 014 RF-8/RF-9: dismiss a device surface whose offer is already over.
   * Best-effort, like the takeover frame: no socket is the normal case.
   */
  async emitOfferWithdrawn(
    userId: number,
    callControlId: string,
    reason: string,
  ): Promise<boolean> {
    const sockets = this.byUser.get(userId);
    if (!sockets || sockets.size === 0) {
      return false;
    }

    const frame = JSON.stringify({
      type: 'offer_withdrawn',
      callControlId,
      reason,
    } satisfies OfferWithdrawnFrame);

    let delivered = false;
    for (const socket of sockets) {
      if (socket.readyState === socket.OPEN) {
        try {
          socket.send(frame);
          delivered = true;
        } catch (error) {
          this.logger.warn(
            `Failed to withdraw ${callControlId} for user ${userId}: ${(error as Error).message}`,
          );
        }
      }
    }
    return delivered;
  }

  /** Spec 018: push a transcript update to the user's screening surface. */
  async emitScreeningUpdate(userId: number, payload: ScreeningUpdatePayload): Promise<boolean> {
    const sockets = this.byUser.get(userId);
    if (!sockets || sockets.size === 0) {
      return false;
    }

    const frame = JSON.stringify(payload);
    let delivered = false;
    for (const socket of sockets) {
      if (socket.readyState === socket.OPEN) {
        try {
          socket.send(frame);
          delivered = true;
        } catch (error) {
          this.logger.warn(
            `Failed to send screening update to user ${userId}: ${(error as Error).message}`,
          );
        }
      }
    }
    return delivered;
  }
  handleConnection(
    socket: WebSocket,
    userId: number,
    expiresAtMs = Number.POSITIVE_INFINITY,
  ): void {
    const identity: RealtimeConnection = { userId, expiresAtMs, isAlive: true };
    this.connections.set(socket, identity);

    let sockets = this.byUser.get(userId);
    if (!sockets) {
      sockets = new Set();
      this.byUser.set(userId, sockets);
    }
    sockets.add(socket);

    socket.on('close', () => this.unregister(socket));
    socket.on('error', () => this.unregister(socket));
    // The answer to the keepalive ping. Cleared when a ping goes out and set
    // again here, so a client that has vanished is caught on the next tick.
    socket.on('pong', () => {
      const identity = this.connections.get(socket);
      if (identity) {
        identity.isAlive = true;
      }
    });
    this.logger.debug(`Realtime client connected for user ${userId}.`);
  }

  handleDisconnect(socket: WebSocket): void {
    this.unregister(socket);
  }

  /**
   * Closes every connection whose access token has expired and returns how many
   * were closed. Exposed for the sweep and for deterministic tests.
   */
  closeExpiredConnections(nowMs: number): number {
    let closed = 0;
    for (const [socket, identity] of this.connections) {
      if (identity.expiresAtMs <= nowMs) {
        try {
          socket.close(4001, 'token expired');
        } catch {
          // Already closing.
        }
        this.unregister(socket);
        closed++;
      }
    }
    return closed;
  }

  /**
   * One keepalive tick. Returns how many sockets were terminated, so the count
   * is observable in tests without reaching into private state.
   *
   * Any frame from the client — the pong, or a real takeover reply — also marks
   * the socket alive, so a responsive client is never dropped mid-conversation.
   */
  pingAliveConnections(): number {
    let terminated = 0;

    for (const [socket, identity] of this.connections) {
      if (!identity.isAlive) {
        // No pong since the last ping: the peer is gone (device asleep, radio
        // dropped, tunnel cut) and the socket is a half-open shell. `terminate`
        // rather than `close`, because a close handshake would never be answered.
        try {
          socket.terminate();
        } catch {
          // Already gone.
        }
        this.unregister(socket);
        terminated++;
        continue;
      }

      identity.isAlive = false;
      try {
        socket.ping();
      } catch {
        // A socket that errors on ping surfaces through 'error'/'close'.
      }
    }

    return terminated;
  }

  private onConnection(socket: WebSocket, request: IncomingMessage): void {
    const identity = this.pending.get(request);
    this.pending.delete(request);

    if (!identity) {
      // Defensive: authorized upgrades always stash an identity.
      socket.close(4401, 'unauthorized');
      return;
    }
    this.handleConnection(socket, identity.userId, identity.expiresAtMs);
  }

  private authorize(request: IncomingMessage): boolean {
    const token = bearerToken(request.headers.authorization);
    if (!token) {
      return false;
    }

    const secret = this.config.get<string>('JWT_SECRET');
    if (!secret) {
      // Same fail-loud policy as the JWT strategy: an empty secret would verify
      // tokens anyone could forge.
      this.logger.error('JWT_SECRET is not configured; rejecting realtime upgrade.');
      return false;
    }

    try {
      const payload = this.jwtService.verify<RealtimeTokenPayload>(token, {
        secret,
        algorithms: ['HS256'],
        clockTolerance: JWT_CLOCK_TOLERANCE_SECONDS,
      });
      if (payload.tokenType !== ACCESS_TOKEN_TYPE || typeof payload.sub !== 'number') {
        return false;
      }

      const identity: RealtimeConnection = {
        userId: payload.sub,
        expiresAtMs:
          typeof payload.exp === 'number' ? payload.exp * 1000 : Number.POSITIVE_INFINITY,
        isAlive: true,
      };
      this.pending.set(request, identity);
      return true;
    } catch {
      // Bad signature, expired, or malformed: all indistinguishable to the peer.
      return false;
    }
  }

  private unregister(socket: WebSocket): void {
    const identity = this.connections.get(socket);
    if (!identity) {
      return;
    }

    this.connections.delete(socket);
    const sockets = this.byUser.get(identity.userId);
    if (sockets) {
      sockets.delete(socket);
      if (sockets.size === 0) {
        this.byUser.delete(identity.userId);
      }
    }
  }
}
