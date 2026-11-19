import {
  getMessaging,
  getToken,
  onMessage,
  onTokenRefresh,
  setBackgroundMessageHandler,
} from '@react-native-firebase/messaging';
import { PermissionsAndroid, type Permission } from 'react-native';

import {
  createTakeoverIntentHandler,
  toDirectRingOffer,
  type RemoteMessageLike,
  type TakeoverScreenLauncher,
} from '../../modules/telecom/call-intent';
import { isDirectRingPushPayload, isVoicemailPushPayload } from '@moshimoshi/shared';
import type { DirectRingBackgroundDeps } from '../telephony/background-direct-ring';
import { runBackgroundDirectRing } from '../telephony/background-direct-ring';
import { loadSession } from '../../auth/session';
import { downloadPendingVoicemails } from '../voicemails/voicemail-downloads';
import type { FcmMessagingPort } from './device-token.service';

/**
 * The one place `@react-native-firebase/messaging` is imported (Spec 008 RF-1,
 * Spec 009 RF-13).
 *
 * Everything above this file reasons about the {@link FcmMessagingPort} shape,
 * so the transport is swappable in tests and the policy in `device-token.service`
 * never depends on the native module directly. React Native Firebase v26 exposes
 * a modular API, so the messaging service is resolved once with `getMessaging()`
 * and passed to each free function.
 */

const messaging = getMessaging();

const POST_NOTIFICATIONS =
  PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS as Permission;

/**
 * Requests the Android 13+ `POST_NOTIFICATIONS` runtime permission.
 *
 * `@react-native-firebase/messaging`'s own `requestPermission` is a no-op on
 * Android API 32+ that always resolves successfully; the real prompt must be
 * shown with `PermissionsAndroid`. Without this the manifest entry is declared
 * but never granted, and every notification is silently dropped. Android-only
 * by construction (AGENTS.md §10), so there is no iOS branch.
 */
async function requestNotificationPermission(): Promise<boolean> {
  try {
    const result = await PermissionsAndroid.request(POST_NOTIFICATIONS);
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

/** Real Firebase messaging, behind the port the policy depends on. */
export const firebaseMessaging: FcmMessagingPort = {
  requestPermission: requestNotificationPermission,
  getToken: () => getToken(messaging),
  onTokenRefresh: (listener) => onTokenRefresh(messaging, listener),
};

/**
 * Launcher seam for the full-screen incoming-call UI.
 *
 * Presenting an Android Full-Screen Incoming Call Intent needs a native
 * `ConnectionService` activity, which this repository does not yet ship
 * (`docs/specs/008-active-call-controls/tasks.md`, Task 3). Until then the
 * background handler classifies and validates the push, then logs it, so the
 * dispatch path is real and testable and only the presentation is deferred.
 */
export function createLoggingTakeoverLauncher(): TakeoverScreenLauncher {
  return {
    async launchTakeoverScreen(payload) {
      console.log('[takeover] screened call waiting:', payload);
    },
  };
}

/**
 * Registers the FCM background message handler (Spec 008 RF-1).
 *
 * Must be called at module scope, before React mounts: `setBackgroundMessageHandler`
 * only fires for messages that arrive while the app is backgrounded, and it has
 * to be attached early enough for the first one not to be dropped.
 */
export function registerBackgroundTakeoverHandler(
  launcher: TakeoverScreenLauncher,
  directRing?: DirectRingBackgroundDeps,
): void {
  const handle = createTakeoverIntentHandler(launcher);
  setBackgroundMessageHandler(messaging, async (message) => {
    const data = (message as RemoteMessageLike)?.data ?? {};

    // Spec 019 RF-13: the native receiver has already drawn the voicemail
    // notification. This headless pass downloads the audio while it is fresh;
    // if the process cannot run the transfer, the row stays pending and the
    // next foreground sweep retries it.
    if (isVoicemailPushPayload(data)) {
      const session = await loadSession().catch(() => null);
      if (session !== null) {
        await downloadPendingVoicemails(session.accessToken).catch(() => undefined);
      }
      return;
    }

    // Spec 017 RF-2: a direct-ring call has no realtime frame, so the background
    // push is the only wake-up. The native receiver has already drawn the call
    // screen; this keeps the SIP registration alive long enough for the dial.
    if (directRing !== undefined && isDirectRingPushPayload(data)) {
      await runBackgroundDirectRing(toDirectRingOffer(data), directRing);
      return;
    }

    await handle(message as RemoteMessageLike);
  });
}

/**
 * Subscribes to messages that arrive while the app is in the foreground.
 *
 * Spec 017 RF-2 needs this because a direct-ring call has no realtime frame: the
 * push is the only wake-up, and a foregrounded app receives it here rather than
 * through the background handler. Returns the unsubscribe function.
 */
export function subscribeToForegroundMessages(
  handler: (data: Record<string, unknown>) => void,
): () => void {
  return onMessage(messaging, (message) => {
    handler((message?.data ?? {}) as Record<string, unknown>);
  });
}
