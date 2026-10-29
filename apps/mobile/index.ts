import { registerRootComponent } from 'expo';

import App from './App';
import { loadSession } from './src/auth/session';
import { answerCall, declineCall } from './src/api/calls';
import { createSystemTakeoverLauncher, telecomCall } from './src/modules/telecom/telecom-call-port';
import { createCallManager } from './src/services/telephony/create-call-manager';
import {
  createLoggingTakeoverLauncher,
  registerBackgroundTakeoverHandler,
} from './src/services/notifications/firebase-messaging';

/**
 * Spec 017 RF-2: the background half of a direct-ring call.
 *
 * A headless context has no navigator and no React tree, so this wiring is built
 * from the same ports the app uses: the native call bus, the stored session and the
 * per-call manager, which is what puts the SIP identity on the network. It is
 * assembled here, at process start, because the push can arrive before any screen
 * exists.
 */

/** One manager per background ring, released when the task settles. */
let backgroundManager: ReturnType<typeof createCallManager> | null = null;

// Must run before the app mounts (Spec 008 RF-1): FCM only delivers background
// messages to a handler that is already attached. The system incoming-call
// screen is presented through the native Telecom module when it is available
// (Spec 014 RF-1/RF-2); when it is not (Expo Go, or a device without Telecom)
// the launcher falls back to logging, because a headless background context
// cannot render the in-app overlay (Spec 014 RF-11, Task 4 owns that path).
registerBackgroundTakeoverHandler(
  createSystemTakeoverLauncher(telecomCall, createLoggingTakeoverLauncher()),
  {
    beginRegistration: async (offer) => {
      const session = await loadSession();
      if (session === null) {
        throw new Error('No signed-in session; the device cannot register.');
      }
      if (backgroundManager !== null) {
        return;
      }
      backgroundManager = createCallManager(session.accessToken);
      backgroundManager.beginOffer(offer);
    },
    endRegistration: async () => {
      const manager = backgroundManager;
      backgroundManager = null;
      await manager?.hangUp().catch(() => undefined);
    },
    telecom: telecomCall,
    reportAnswered: async (callControlId) => {
      const session = await loadSession();
      if (session !== null) {
        await answerCall(session.accessToken, callControlId);
      }
    },
    reportDeclined: async (callControlId) => {
      const session = await loadSession();
      if (session !== null) {
        await declineCall(session.accessToken, callControlId);
      }
    },
  },
);

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
