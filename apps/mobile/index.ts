import { registerRootComponent } from 'expo';

import App from './App';
import {
  createLoggingTakeoverLauncher,
  registerBackgroundTakeoverHandler,
} from './src/services/notifications/firebase-messaging';

// Must run before the app mounts (Spec 008 RF-1): FCM only delivers background
// messages to a handler that is already attached. The launcher is a seam until
// the native full-screen activity lands (Spec 008 tasks.md, Task 3).
registerBackgroundTakeoverHandler(createLoggingTakeoverLauncher());

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
