import { Inject, Injectable, Logger } from '@nestjs/common';

/**
 * Spec 008 RF-1: offering the user a takeover of a screened call.
 *
 * ## Two channels, because neither alone is sufficient
 *
 * The **foreground fast path** is a realtime signal to the app's open WebSocket.
 * It is near-instant, but it only exists while the app is connected, which
 * excludes exactly the case RF-1 cares about most: a locked device.
 *
 * The **background path** is a high-priority FCM data message. It reaches a
 * locked device and launches the full-screen incoming-call intent, but it costs a
 * network round trip and can be dropped by a flaky network.
 *
 * Both are attempted, independently. A failure on one must not cost the other:
 * "no socket" is the normal state of a locked phone, and that is precisely when
 * the push matters most.
 *
 * ## No new dependency
 *
 * Both channels are ports. The realtime one is delivered through the existing
 * in-process event surface rather than a new WebSocket server, and the FCM one is
 * a dispatcher interface. The FCM payload builder is a pure exported function so
 * its shape — priority, TTL, data-only — is verifiable without a device.
 */

/** The realtime signal delivered to a connected client. */
export interface TakeoverSignal {
  callControlId: string;
  userId: number;
  callerNumber: string;
  startedAtMs: number;
}

/** Foreground fast path. */
export interface TakeoverSignalPort {
  emitTakeoverAvailable(signal: TakeoverSignal): Promise<void>;
}

/** The FCM data payload shape. */
export interface TakeoverPushPayload {
  data: {
    type: 'active_call_takeover';
    callControlId: string;
    callerNumber: string;
    startedAtMs: number;
  };
  android: {
    priority: 'high';
    /** RFC 3339 expiry. Zero means deliver now or never. */
    ttl: number;
  };
}

/** Background path. */
export interface TakeoverPushPort {
  dispatchHighPriority(payload: TakeoverPushPayload): Promise<boolean>;
}

export const TAKEOVER_SIGNAL_PORT = Symbol('TAKEOVER_SIGNAL_PORT');
export const TAKEOVER_PUSH_PORT = Symbol('TAKEOVER_PUSH_PORT');

/**
 * Builds the FCM payload for a takeover prompt.
 *
 * `ttl: 0` is deliberate. A takeover prompt for a call that ended ten minutes
 * ago is worse than no prompt at all: it would offer the user a call that no
 * longer exists. Zero means "deliver immediately or drop".
 *
 * Data-only, with no `notification` block, so the app's own full-screen intent
 * (Task 3) presents the UI rather than competing with a system notification.
 */
export function BuildTakeoverPushPayload(
  signal?: Pick<TakeoverSignal, 'callControlId' | 'callerNumber' | 'startedAtMs'>,
): TakeoverPushPayload {
  return {
    data: {
      type: 'active_call_takeover',
      callControlId: signal?.callControlId ?? '',
      callerNumber: signal?.callerNumber ?? '',
      startedAtMs: signal?.startedAtMs ?? 0,
    },
    android: {
      priority: 'high',
      ttl: 0,
    },
  };
}

export interface TakeoverDispatchResult {
  signalled: boolean;
  pushed: boolean;
}

@Injectable()
export class TakeoverNotificationService {
  private readonly logger = new Logger(TakeoverNotificationService.name);

  /** Calls already announced, so a redelivered webhook cannot double-notify. */
  private readonly announced = new Set<string>();

  constructor(
    @Inject(TAKEOVER_SIGNAL_PORT) private readonly signalPort: TakeoverSignalPort,
    @Inject(TAKEOVER_PUSH_PORT) private readonly pushPort: TakeoverPushPort,
  ) {}

  /**
   * RF-1: announce that `callControlId` can be taken over.
   *
   * Idempotent per call: Telnyx redelivers webhooks, and a user who is prompted
   * twice for one call is being asked to answer the same call twice.
   */
  async notifyTakeoverAvailable(signal: TakeoverSignal): Promise<TakeoverDispatchResult> {
    if (this.announced.has(signal.callControlId)) {
      return { signalled: false, pushed: false };
    }
    this.announced.add(signal.callControlId);

    // Sequential rather than parallel: the socket attempt is cheap and its
    // failure is expected, so ordering keeps the logs readable and the outcome
    // deterministic.
    const signalled = await this.attemptSignal(signal);
    const pushed = await this.attemptPush(signal);

    return { signalled, pushed };
  }

  /** Forgets a call, so a later call with the same id can be announced again. */
  clearTakeover(callControlId: string): void {
    this.announced.delete(callControlId);
  }

  private async attemptSignal(signal: TakeoverSignal): Promise<boolean> {
    try {
      await this.signalPort.emitTakeoverAvailable(signal);
      return true;
    } catch (error) {
      // Expected whenever the app is not connected, which is the normal state
      // of a locked device. Logged, never rethrown.
      this.logger.debug(
        `No realtime channel for user ${signal.userId}: ${(error as Error).message}`,
      );
      return false;
    }
  }

  private async attemptPush(signal: TakeoverSignal): Promise<boolean> {
    try {
      return await this.pushPort.dispatchHighPriority(
        BuildTakeoverPushPayload({
          callControlId: signal.callControlId,
          callerNumber: signal.callerNumber,
          startedAtMs: signal.startedAtMs,
        }),
      );
    } catch (error) {
      this.logger.warn(
        `Push dispatch failed for ${signal.callControlId}: ${(error as Error).message}`,
      );
      return false;
    }
  }
}