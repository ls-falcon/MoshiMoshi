/**
 * Global Jest mocks.
 *
 * `react-native-safe-area-context`: the screens read top insets with
 * `useSafeAreaInsets` and the app mounts a `SafeAreaProvider`. jest-expo's preset
 * auto-mocks the library's *native* TurboModules, but the JS hooks still read a
 * React context that only a provider supplies — without one they throw
 * `NO_INSETS_ERROR`. Specs render screens directly (no provider), so the module
 * is mocked here instead: values are fixture-constant and never trigger the
 * native path, keeping the render tests deterministic.
 *
 * `@react-native-firebase/messaging` (v26 modular API): a native module that
 * jest-expo cannot load. The JS code calls the named functions (`getMessaging()`,
 * `getToken()`, `onTokenRefresh()`, `setBackgroundMessageHandler()`), so the mock
 * exposes those as inert jest.fn stubs: `getToken` resolves to `null` (no token
 * to register) and the subscription setters return no-op unsubscribers. Specs
 * that assert behaviour instrument these stubs or inject their own port.
 */
const { jest } = require('@jest/globals');

jest.mock('react-native-safe-area-context', () => {
  const React = require('react');
  const { View } = require('react-native');

  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const frame = { x: 0, y: 0, width: 320, height: 640 };

  return {
    SafeAreaProvider: ({ children }) => React.createElement(React.Fragment, null, children),
    SafeAreaView: (props) => React.createElement(View, props),
    SafeAreaConsumer: ({ children }) => (typeof children === 'function' ? children(insets) : null),
    SafeAreaInsetsContext: React.createContext(insets),
    SafeAreaFrameContext: React.createContext(frame),
    useSafeAreaInsets: () => insets,
    useSafeAreaFrame: () => frame,
    useSafeArea: () => insets,
    initialWindowMetrics: { insets, frame },
  };
});

jest.mock('@react-native-firebase/messaging', () => ({
  __esModule: true,
  getMessaging: jest.fn(() => ({ __mockMessaging: true })),
  getToken: jest.fn(async () => null),
  onTokenRefresh: jest.fn(() => () => {}),
  setBackgroundMessageHandler: jest.fn(),
  onMessage: jest.fn(() => () => {}),
}));

jest.mock('@react-native-firebase/app', () => ({
  __esModule: true,
  getApp: jest.fn(() => ({ __mockApp: true })),
}));

jest.mock('expo-contacts', () => ({
  requestPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  Contact: { getAllDetails: jest.fn().mockResolvedValue([]) },
  ContactField: { FULL_NAME: 'fullName', PHONES: 'phones' },
}));

jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///documents/',
  getInfoAsync: jest.fn(async () => ({ exists: false })),
  makeDirectoryAsync: jest.fn(async () => undefined),
  downloadAsync: jest.fn(async () => ({ status: 200, uri: 'file:///documents/voicemails/v.mp3' })),
  deleteAsync: jest.fn(async () => undefined),
}));

jest.mock('expo-audio', () => ({
  useAudioPlayer: jest.fn(() => ({ play: jest.fn(), pause: jest.fn() })),
  useAudioPlayerStatus: jest.fn(() => ({ playing: false })),
}));

/**
 * `react-native-keyboard-controller`: a native module (and Expo Go is
 * unsupported). Specs render screens directly, so `KeyboardProvider` and the
 * scroll views are replaced by inert equivalents that keep the same props
 * (`contentContainerStyle`, `keyboardShouldPersistTaps`, …) so the rendered
 * tree stays queryable by testID.
 */
jest.mock('react-native-keyboard-controller', () => {
  const React = require('react');
  const { ScrollView, View } = require('react-native');

  return {
    KeyboardProvider: ({ children }) => React.createElement(React.Fragment, null, children),
    KeyboardAwareScrollView: (props) => React.createElement(ScrollView, props),
    KeyboardAvoidingView: (props) => React.createElement(View, props),
  };
});

/**
 * `lucide-react-native`: the barrel re-exports every icon (about 1.8k ESM
 * modules), which no screen test asserts on. Loading it per suite costs minutes
 * of transform time and made a render test time out under parallel load, so it
 * is replaced by one inert component for every named export.
 */
jest.mock('lucide-react-native', () => {
  const React = require('react');
  const { View } = require('react-native');

  const Icon = ({ size, color, strokeWidth, ...rest }) => React.createElement(View, rest);
  const module = { __esModule: true };

  return new Proxy(module, {
    get: (target, property) => {
      if (property === '__esModule') return true;
      return typeof property === 'symbol' ? undefined : Icon;
    },
  });
});
