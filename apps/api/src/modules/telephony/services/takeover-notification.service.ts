import { Inject, Injectable, Logger } from '@nestjs/common';
import { ANSWER_OFFER_DEADLINE_MS } from '@moshimoshi/shared';
import type { CallerIdentity, NameMatchResult } from '@moshimoshi/shared';

/**
 * Spec 008 RF-1: offering the user a takeover of a screened call.
 *
 * ## Two channels, because neither alone is sufficient
 *
 * The **foreground fast path** is a realtime signal to the app's open WebSocket
 * (Spec 008 RF-1, owned by `RealtimeServer`). It is near-instant, but it only
 * exists while the app is connected, which excludes exactly the case RF-1 cares
 * about most: a locked device.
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
 * Both channels are ports. The realtime one is an interface the WebSocket server
 * implements; the FCM one is a dispatcher interface. The FCM payload builder is a
 * pure exported function so its shape — priority, TTL, data-only — is verifiable
 * without a device.
 */

/** The realtime signal delivered to a connected client. */
export interface TakeoverSignal {
  callControlId: string;
  userId: number;
  callerNumber: string;
  startedAtMs: number;
  /**
   * Spec 009 RF-8, RF-24: the instant the offer expires. Optional so a caller
   * that predates the deadline contract still gets a valid payload; the builder
   * falls back to `startedAtMs + ANSWER_OFFER_DEADLINE_MS`.
   */
  deadlineAtMs?: number;
  /** Spec 018: the advisory result of the assistant's name comparison. */
  nameMatch?: NameMatchResult;
  /** Spec 016: carrier, line type and preventive risk shown on the offer. */
  callerIdentity?: CallerIdentity;
}

/** Foreground fast path. Resolves true when at least one client received it. */
export interface TakeoverSignalPort {
  emitTakeoverAvailable(signal: TakeoverSignal): Promise<boolean>;
  /**
   * Spec 014 RF-8/RF-9, Spec 018 RF-15: the offer no longer exists, so the
   * device must dismiss whatever surface it is showing. Optional so older
   * implementations and test doubles remain valid.
   */
  emitOfferWithdrawn?(
    userId: number,
    callControlId: string,
    reason: string,
  ): Promise<boolean>;
}

/** The two action identifiers the notification offers (RF-10). */
export interface TakeoverPushActions {
  answer: 'answer';
  decline: 'decline';
}

/** The FCM data payload shape. */
export interface TakeoverPushPayload {
  data: {
    type: 'active_call_takeover';
    callControlId: string;
    callerNumber: string;
    startedAtMs: number;
    /** Spec 009 RF-8: epoch milliseconds at which the offer expires. */
    deadlineAt: number;
    /** Spec 009 RF-10: exactly one Answer and one Decline. */
    actions: TakeoverPushActions;
    /** Spec 018: advisory name comparison result. */
    nameMatch?: NameMatchResult;
    /**
     * Spec 016: the identity record, JSON-encoded because FCM data values must
     * be strings. The device parses it back into the same object shape.
     */
    callerIdentity?: string;
  };
  android: {
    priority: 'high';
    /** RFC 3339 expiry. Zero means deliver now or never. */
    ttl: number;
  };
}

/**
 * Background path.
 *
 * The recipient is addressed by `userId`, not carried in the payload: the device
 * token is server-side state (Spec 009 RF-16), so the payload stays a pure wire
 * contract with nothing about which account owns it.
 */
export interface TakeoverPushPort {
  dispatchHighPriority(userId: number, payload: TakeoverPushPayload): Promise<boolean>;
}

export const TAKEOVER_SIGNAL_PORT = Symbol('TAKEOVER_SIGNAL_PORT');
export const TAKEOVER_PUSH_PORT = Symbol('TAKEOVER_PUSH_PORT');

/**
 * Builds the FCM payload for a takeover prompt.
 *
 * `ttl: 0` is deliberate. A takeover prompt for a call that ended ten minutes
 * ago is worse than no prompt at all: it would offer the user a call that no
 * longer exists. Zero means "deliver now or never".
 *
 * Data-only, with no `notification` block, so the app's own full-screen intent
 * (Task 3) presents the UI rather than competing with a system notification.
 *
 * Spec 009 RF-6, RF-10: the payload also carries the offer's `deadlineAt` and the
 * two action identifiers, so the device can render both buttons and refuse to
 * answer after the window. It stays free of credential material.
 */
export function BuildTakeoverPushPayload(
  signal?: Partial<
    Pick<
      TakeoverSignal,
      'callControlId' | 'callerNumber' | 'startedAtMs' | 'deadlineAtMs' | 'nameMatch' | 'callerIdentity'
    >
  >,
): TakeoverPushPayload {
  const startedAtMs = signal?.startedAtMs ?? 0;
  return {
    data: {
      type: 'active_call_takeover',
      callControlId: signal?.callControlId ?? '',
      callerNumber: signal?.callerNumber ?? '',
      startedAtMs,
      deadlineAt: signal?.deadlineAtMs ?? startedAtMs + ANSWER_OFFER_DEADLINE_MS,
      actions: { answer: 'answer', decline: 'decline' },
      ...(signal?.nameMatch ? { nameMatch: signal.nameMatch } : {}),
      ...(signal?.callerIdentity
        ? { callerIdentity: JSON.stringify(signal.callerIdentity) }
        : {}),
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

  /**
   * Spec 014 RF-8/RF-9, Spec 018 RF-15: tell the device the offer is gone.
   *
   * Fire-and-forget: the call is already being concluded server-side, and a
   * disconnected device (the normal case for a locked phone) must not delay the
   * carrier hangup or the mailbox handoff.
   */
  async withdrawOffer(
    userId: number,
    callControlId: string,
    reason: string = 'no_longer_available',
  ): Promise<void> {
    try {
      await this.signalPort.emitOfferWithdrawn?.(userId, callControlId, reason);
    } catch (error) {
      this.logger.debug(
        `Withdrawal for ${callControlId} not delivered: ${(error as Error).message}`,
      );
    }
  }

  private async attemptSignal(signal: TakeoverSignal): Promise<boolean> {
    try {
      return await this.signalPort.emitTakeoverAvailable(signal);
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
        signal.userId,
        BuildTakeoverPushPayload({
          callControlId: signal.callControlId,
          callerNumber: signal.callerNumber,
          startedAtMs: signal.startedAtMs,
          deadlineAtMs: signal.deadlineAtMs,
          nameMatch: signal.nameMatch,
          callerIdentity: signal.callerIdentity,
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