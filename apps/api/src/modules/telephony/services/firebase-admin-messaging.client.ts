import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { cert, getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getMessaging, type Message } from 'firebase-admin/messaging';

import {
  UnregisteredFcmTokenError,
  buildFcmData,
  type FcmMessagingClient,
} from './fcm-takeover-push.service';
import type { TakeoverPushPayload } from './takeover-notification.service';
import type { DirectRingPushPayload, VoicemailPushPayload } from '@moshimoshi/shared';

/**
 * Spec 008 RF-1: the Firebase Admin SDK adapter for the background push channel.
 *
 * ## Credentials are configuration, never code
 *
 * The service account is read from the environment
 * (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`), the
 * same policy the master Telnyx key follows (AGENTS.md 2.4, 11.4). The private key
 * is only ever held in this server-side process; it never reaches the device. A
 * missing triple is what makes `TelephonyModule` fall back to the logging port.
 *
 * ## Sent through FCM HTTP v1, data-only
 *
 * The message carries a `data` map and no `notification` block, so the app's own
 * full-screen intent presents the UI (Task 3) instead of a system notification
 * racing it. `android.priority: 'high'` wakes a dozing device and `ttl: 0` means
 * deliver now or never, so a prompt for an already-ended call cannot surface.
 */

/** The one env var holding multiline PEM material; `\n` must survive `.env`. */
export const FCM_PRIVATE_KEY_ENV = 'FIREBASE_PRIVATE_KEY';

const APP_NAME = 'moshimoshi-fcm';

@Injectable()
export class FirebaseAdminMessagingClient implements FcmMessagingClient {
  private readonly logger = new Logger(FirebaseAdminMessagingClient.name);
  private app: App | null = null;

  constructor(private readonly config: ConfigService) {}

  /** True when all three service-account values are present. */
  static isConfigured(config: ConfigService): boolean {
    return Boolean(
      config.get<string>('FIREBASE_PROJECT_ID') &&
        config.get<string>('FIREBASE_CLIENT_EMAIL') &&
        config.get<string>(FCM_PRIVATE_KEY_ENV),
    );
  }

  async send(
    fcmToken: string,
    payload: TakeoverPushPayload | VoicemailPushPayload | DirectRingPushPayload,
  ): Promise<void> {
    try {
      await getMessaging(this.resolveApp()).send(this.toMessage(fcmToken, payload));
    } catch (error) {
      if (isUnregisteredTokenError(error)) {
        throw new UnregisteredFcmTokenError();
      }
      throw error;
    }
  }

  /** Initialises the Admin app lazily, once, on the first send. */
  private resolveApp(): App {
    if (this.app) {
      return this.app;
    }

    const projectId = this.requireConfig('FIREBASE_PROJECT_ID');
    const clientEmail = this.requireConfig('FIREBASE_CLIENT_EMAIL');
    // `.env` stores the PEM on one line with literal `\n`; the SDK needs real
    // newlines or it rejects the key.
    const privateKey = this.requireConfig(FCM_PRIVATE_KEY_ENV).replace(/\\n/g, '\n');

    this.app = getApps().some((existing) => existing.name === APP_NAME)
      ? getApp(APP_NAME)
      : initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) }, APP_NAME);

    this.logger.log(`FCM transport initialised for project ${projectId}.`);
    return this.app;
  }

  private requireConfig(key: string): string {
    const value = this.config.get<string>(key);
    if (!value) {
      throw new Error(`${key} is not configured`);
    }
    return value;
  }

  private toMessage(
    fcmToken: string,
    payload: TakeoverPushPayload | VoicemailPushPayload | DirectRingPushPayload,
  ): Message {
    const android =
      'data' in payload
        ? payload.android
        : payload.type === 'direct_call_ringing'
          ? { priority: 'high' as const, ttl: 30 }
          : { priority: 'high' as const, ttl: 0 };
    return {
      token: fcmToken,
      data: buildFcmData(payload),
      android: {
        priority: android.priority,
        ttl: android.ttl,
      },
    };
  }
}

/**
 * True when FCM reports the token as permanently gone.
 *
 * Covers the HTTP v1 code and the legacy alias, because both can appear depending
 * on the SDK version. Anything else — a network error, a quota rejection — is
 * transient and must not delete a valid token.
 */
export function isUnregisteredTokenError(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;
  if (typeof code !== 'string') {
    return false;
  }
  return (
    code.includes('registration-token-not-registered') ||
    code.includes('invalid-registration-token')
  );
}
