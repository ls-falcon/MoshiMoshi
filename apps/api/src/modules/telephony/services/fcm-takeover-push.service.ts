import { Inject, Injectable, Logger } from '@nestjs/common';

import type { DirectRingPushPayload, VoicemailPushPayload } from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';
import type {
  TakeoverPushPayload,
  TakeoverPushPort,
} from './takeover-notification.service';

/**
 * Spec 008 RF-1 / Spec 009 RF-13, RF-16: the real background push transport.
 *
 * ## The device token is server state, the payload is a wire contract
 *
 * The FCM registration token lives on `User.fcm_token`, written by the device
 * when it registers (`PATCH /users/me/fcm-token`). This service joins the two:
 * it addresses the recipient by `userId`, reads the token, and sends. A user with
 * no token is *undeliverable* — not an error — which is precisely the signal
 * `TakeoverNotificationService` uses to conclude the call without holding the
 * caller for the full 20-second window (RF-9, RF-16).
 *
 * ## The SDK sits behind a port
 *
 * `FcmMessagingClient` is the boundary to `firebase-admin`. Keeping it a port
 * means every branch here — no token, send success, send failure, a stale token
 * that must be cleared — is testable without credentials or a network, and the
 * transport can be swapped without touching this policy.
 */

/** The boundary to the Firebase Admin SDK. Throws when the send fails. */
export interface FcmMessagingClient {
  send(
    fcmToken: string,
    payload: TakeoverPushPayload | VoicemailPushPayload | DirectRingPushPayload,
  ): Promise<void>;
}

export const FCM_MESSAGING_CLIENT = Symbol('FCM_MESSAGING_CLIENT');

/**
 * A token FCM itself reports as no longer registered.
 *
 * Distinct from a transient failure (a network blip, a quota rejection): this one
 * is permanent, so the stale token is cleared rather than left to fail on every
 * future call.
 */
export class UnregisteredFcmTokenError extends Error {
  constructor(message = 'FCM token is no longer registered') {
    super(message);
    this.name = 'UnregisteredFcmTokenError';
  }
}

/**
 * Projects the typed push payload onto FCM's data map.
 *
 * FCM's HTTP v1 API only accepts string values in `data`, so the numeric fields
 * are stringified and the `actions` map is JSON-encoded. The device's
 * `call-intent.ts` reader already tolerates the string form of `startedAtMs`, so
 * this is the one conversion that lets the typed payload cross an API that has no
 * notion of types.
 */
export function buildFcmData(
  payload: TakeoverPushPayload | VoicemailPushPayload | DirectRingPushPayload,
): Record<string, string> {
  if ('data' in payload) {
    return {
      type: payload.data.type,
      callControlId: payload.data.callControlId,
      callerNumber: payload.data.callerNumber,
      startedAtMs: String(payload.data.startedAtMs),
      deadlineAt: String(payload.data.deadlineAt),
      actions: JSON.stringify(payload.data.actions),
      // Spec 018, Spec 016, Spec 021: the device needs these to render the name
      // result, the caller identity and the phrase controls when it adopts the
      // offer from the notification instead of the realtime frame.
      ...(payload.data.nameMatch ? { nameMatch: payload.data.nameMatch } : {}),
      ...(payload.data.callerIdentity
        ? { callerIdentity: payload.data.callerIdentity }
        : {}),
    };
  }
  if (payload.type === 'direct_call_ringing') {
    return {
      type: payload.type,
      callControlId: payload.callControlId,
      callerNumber: payload.callerNumber,
      startedAtMs: String(payload.startedAtMs),
    };
  }
  return {
    type: payload.type,
    voicemailId: String(payload.voicemailId),
    callerNumber: payload.callerNumber,
    excerpt: payload.excerpt,
  };
}

@Injectable()
export class FcmTakeoverPushService implements TakeoverPushPort {
  private readonly logger = new Logger(FcmTakeoverPushService.name);

  constructor(
    @Inject(FCM_MESSAGING_CLIENT) private readonly messaging: FcmMessagingClient,
    private readonly prisma: PrismaService,
  ) {}

  async dispatchHighPriority(
    userId: number,
    payload: TakeoverPushPayload,
  ): Promise<boolean> {
    return this.dispatch(userId, payload, 'Takeover');
  }

  /**
   * Spec 019: announce a stored voicemail. Same token lookup and stale-token
   * handling as the call offer, but a different data payload.
   */
  async dispatchVoicemail(
    userId: number,
    payload: VoicemailPushPayload,
  ): Promise<boolean> {
    return this.dispatch(userId, payload, 'Voicemail');
  }

  /**
   * Spec 017 RF-2: wake the app so it registers before the direct-ring dial.
   *
   * Same token lookup and stale-token handling as the other pushes. A failure is
   * reported, not thrown: the dial still happens, and a device that never
   * registered simply ends in the mailbox.
   */
  async dispatchDirectRing(
    userId: number,
    payload: DirectRingPushPayload,
  ): Promise<boolean> {
    return this.dispatch(userId, payload, 'Direct-ring');
  }

  /**
   * The one send path: resolve the token, send, and treat an unregistered token
   * as permanent. `label` only shapes the log line.
   */
  private async dispatch(
    userId: number,
    payload: TakeoverPushPayload | VoicemailPushPayload | DirectRingPushPayload,
    label: string,
  ): Promise<boolean> {
    const user = await this.prisma.user.findFirst({
      where: { user_id: userId },
      select: { fcm_token: true },
    });

    const token = user?.fcm_token;
    if (!token) {
      this.logger.debug(`No FCM token for user ${userId}; ${label} push undeliverable.`);
      return false;
    }

    try {
      await this.messaging.send(token, payload);
      return true;
    } catch (error) {
      if (error instanceof UnregisteredFcmTokenError) {
        await this.clearStaleToken(userId, token);
      }
      this.logger.warn(`${label} push failed for user ${userId}: ${(error as Error).message}`);
      return false;
    }
  }

  /**
   * Removes a token FCM rejected as unregistered.
   *
   * Scoped to the exact token value, so a token the device refreshed between the
   * read and this write is never cleared by a stale failure.
   */
  private async clearStaleToken(userId: number, token: string): Promise<void> {
    await this.prisma.user.updateMany({
      where: { user_id: userId, fcm_token: token },
      data: { fcm_token: null },
    });
  }
}
