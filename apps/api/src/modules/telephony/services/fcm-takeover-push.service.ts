import { Inject, Injectable, Logger } from '@nestjs/common';

import type { VoicemailPushPayload } from '@moshimoshi/shared';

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
 * caller for the full 15-second window (RF-9, RF-16).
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
    payload: TakeoverPushPayload | VoicemailPushPayload,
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
  payload: TakeoverPushPayload | VoicemailPushPayload,
): Record<string, string> {
  if ('data' in payload) {
    return {
      type: payload.data.type,
      callControlId: payload.data.callControlId,
      callerNumber: payload.data.callerNumber,
      startedAtMs: String(payload.data.startedAtMs),
      deadlineAt: String(payload.data.deadlineAt),
      actions: JSON.stringify(payload.data.actions),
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
    const user = await this.prisma.user.findFirst({
      where: { user_id: userId },
      select: { fcm_token: true },
    });

    const token = user?.fcm_token;
    if (!token) {
      // RF-16: a user who never registered a device is unreachable, not an error.
      this.logger.debug(`No FCM token for user ${userId}; takeover push undeliverable.`);
      return false;
    }

    try {
      await this.messaging.send(token, payload);
      return true;
    } catch (error) {
      if (error instanceof UnregisteredFcmTokenError) {
        await this.clearStaleToken(userId, token);
      }
      this.logger.warn(
        `FCM push failed for user ${userId}: ${(error as Error).message}`,
      );
      return false;
    }
  }

  /**
   * Spec 019: announce a stored voicemail. Same token lookup and stale-token
   * handling as the call offer, but a different data payload.
   */
  async dispatchVoicemail(
    userId: number,
    payload: VoicemailPushPayload,
  ): Promise<boolean> {
    const user = await this.prisma.user.findFirst({
      where: { user_id: userId },
      select: { fcm_token: true },
    });

    const token = user?.fcm_token;
    if (!token) {
      this.logger.debug(`No FCM token for user ${userId}; voicemail push undeliverable.`);
      return false;
    }

    try {
      await this.messaging.send(token, payload);
      return true;
    } catch (error) {
      if (error instanceof UnregisteredFcmTokenError) {
        await this.clearStaleToken(userId, token);
      }
      this.logger.warn(
        `Voicemail push failed for user ${userId}: ${(error as Error).message}`,
      );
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
