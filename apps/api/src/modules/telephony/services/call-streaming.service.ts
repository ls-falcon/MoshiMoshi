import { EventEmitter } from 'node:events';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { TelnyxCallControlService } from './telnyx-call-control.service';

/**
 * Spec 005 RF-1, RF-11, RF-12: the inbound audio path.
 *
 * Answers the call, asks Telnyx to stream its media to our WebSocket, and
 * republishes every media chunk as an in-process event. Nothing here interprets
 * audio: that is {@link VadProcessorService}'s job, which is why this service has
 * no audio dependency and can be tested without one.
 *
 * Events (a Node `EventEmitter`, not Nest's, so this module has no extra
 * dependency and the audio module can subscribe without creating a cycle):
 *
 *   - `call:started` (callControlId) - the call is answered and streaming is on.
 *   - `call:frame`   (callControlId, Buffer) - one raw media chunk.
 *   - `call:ended`   (callControlId, reason) - the session was released.
 *
 * RF-12 is load-bearing: chunks are forwarded and never accumulated here. The
 * only retained audio is whatever a listener holds, and every session is torn
 * down on `endSession` or shutdown so nothing survives the call.
 */
export const CALL_STREAM_STARTED_EVENT = 'call:started';
export const CALL_FRAME_EVENT = 'call:frame';
export const CALL_STREAM_ENDED_EVENT = 'call:ended';

/** Why a media session stopped. `hangup` covers Telnyx-initiated teardown. */
export type CallStreamEndReason = 'hangup' | 'shutdown';

export interface MediaSocket {
  send(payload: string): void;
  close(): void;
  /** Registers the handler invoked for every media chunk Telnyx pushes. */
  onMessage(handler: (data: Buffer | string) => void): void;
}

/**
 * Identity of the call being screened.
 *
 * Passed at answer time so the silence gate can arm synchronously. Without it the
 * gate has to look the row up, and media chunks that arrive in that gap are
 * dropped: the first frames of a call are exactly the ones that decide whether a
 * human is present.
 */
export interface ScreenedCallIdentity {
  userId: number;
  callId: number;
}

interface CallSession {
  callControlId: string;
  socket: MediaSocket | null;
}

@Injectable()
export class CallStreamingService extends EventEmitter implements OnModuleDestroy {
  private readonly logger = new Logger(CallStreamingService.name);
  private readonly sessions = new Map<string, CallSession>();

  constructor(
    private readonly configService: ConfigService,
    private readonly callControl: TelnyxCallControlService,
  ) {
    // Several concurrent calls are normal (RF-9), so the default cap of 10
    // listeners is not enough headroom once each call adds three subscribers.
    super();
    this.setMaxListeners(0);
  }

  /** Public WebSocket URL Telnyx connects back to for media. */
  get streamUrl(): string {
    return this.configService.get<string>('MEDIA_STREAM_URL') ?? '';
  }

  get activeSessionCount(): number {
    return this.sessions.size;
  }

  hasSession(callControlId: string): boolean {
    return this.sessions.has(callControlId);
  }

  /** Diagnostic for RF-12: this service must always report zero retained bytes. */
  get retainedFrameBytes(): number {
    return 0;
  }

  /**
   * RF-1: answer, then stream. Order matters, because Telnyx rejects a streaming
   * command on an unanswered call.
   *
   * Idempotent, because a redelivered webhook must not answer a live call twice.
   */
  async answerAndStream(
    callControlId: string,
    streamUrl?: string,
    identity?: ScreenedCallIdentity,
  ): Promise<boolean> {
    if (this.sessions.has(callControlId)) {
      return true;
    }

    const answered = await this.callControl.answerCall(callControlId);
    if (!answered) {
      return false;
    }

    const url = streamUrl || this.streamUrl;
    const streaming = await this.callControl.startStreaming(callControlId, url);
    if (!streaming) {
      return false;
    }

    this.sessions.set(callControlId, { callControlId, socket: null });
    this.emit(CALL_STREAM_STARTED_EVENT, callControlId, identity);
    return true;
  }

  /**
   * Binds the transport that Telnyx streams media over. Kept separate from
   * {@link answerAndStream} so the signalling path and the transport seam can be
   * tested independently, and so the WebSocket server is an integration detail
   * this service does not own.
   */
  attachSocket(callControlId: string, socket: MediaSocket): void {
    const session = this.sessions.get(callControlId);
    if (!session) {
      // A frame for a session that never started is dropped rather than
      // resurrecting it: RF-7 treats absent audio as silence, and a half-started
      // session has no call record to hang up.
      socket.close();
      return;
    }

    session.socket = socket;
    socket.onMessage((data: Buffer | string) => {
      const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
      // An empty chunk is still delivered (RF-7): a dropped stream must look like
      // silence to the gate, not like a missing event.
      this.emit(CALL_FRAME_EVENT, callControlId, chunk);
    });
  }

  /** RF-12: release the session, its socket, and any buffered audio. */
  async endSession(callControlId: string, reason: CallStreamEndReason = 'hangup'): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return;
    }

    this.sessions.delete(callControlId);
    session.socket?.close();
    this.emit(CALL_STREAM_ENDED_EVENT, callControlId, reason);
  }

  /** RF-12: nothing outlives the process, so every session is torn down. */
  async disposeAll(): Promise<void> {
    for (const callControlId of [...this.sessions.keys()]) {
      await this.endSession(callControlId, 'shutdown');
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.disposeAll();
  }
}
