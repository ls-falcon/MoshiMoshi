import { registerRootComponent } from 'expo';

import App from './App';
import {
  createLoggingTakeoverLauncher,
  registerBackgroundTakeoverHandler,
} from './src/services/notifications/firebase-messaging';
import {
  createSystemTakeoverLauncher,
  telecomCall,
} from './src/modules/telecom/telecom-call-port';

// Must run before the app mounts (Spec 008 RF-1): FCM only delivers background
// messages to a handler that is already attached. The system incoming-call
// screen is presented through the native Telecom module when it is available
// (Spec 014 RF-1/RF-2); when it is not (Expo Go, or a device without Telecom)
// the launcher falls back to logging, because a headless background context
// cannot render the in-app overlay (Spec 014 RF-11, Task 4 owns that path).
registerBackgroundTakeoverHandler(
  createSystemTakeoverLauncher(telecomCall, createLoggingTakeoverLauncher()),
);

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
