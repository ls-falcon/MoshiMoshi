/**
 * Global Jest mock for `react-native-safe-area-context`.
 *
 * The screens read top insets with `useSafeAreaInsets` and the app mounts a
 * `SafeAreaProvider`. jest-expo's preset auto-mocks the library's *native*
 * TurboModules, but the JS hooks (`useSafeAreaInsets`) still read a React
 * context that only a provider supplies — without one they throw
 * `NO_INSETS_ERROR`. Specs render screens directly (no provider), so the module
 * is mocked here instead: values are fixture-constant and never trigger the
 * native path, keeping the render tests deterministic.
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