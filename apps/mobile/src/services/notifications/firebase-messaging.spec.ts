import * as messaging from '@react-native-firebase/messaging';

import {
  createLoggingTakeoverLauncher,
  firebaseMessaging,
  registerBackgroundTakeoverHandler,
} from './firebase-messaging';

/**
 * The native module is mocked globally in `jest.setup.js` (v26 modular API);
 * these tests instrument the named stubs.
 */
const mocked = messaging as unknown as {
  getMessaging: jest.Mock;
  getToken: jest.Mock;
  onTokenRefresh: jest.Mock;
  setBackgroundMessageHandler: jest.Mock;
};

/** The `Messaging` instance the adapter captured at import time. */
const instance = mocked.getMessaging.mock.results[0]?.value;

describe('firebaseMessaging adapter (Spec 009 RF-13)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('delegates getToken to Firebase with the shared Messaging instance', async () => {
    mocked.getToken.mockResolvedValue('native-token');

    await expect(firebaseMessaging.getToken()).resolves.toBe('native-token');
    expect(mocked.getToken).toHaveBeenCalledWith(instance);
  });

  it('delegates onTokenRefresh and returns the native unsubscribe', () => {
    const unsubscribe = jest.fn();
    mocked.onTokenRefresh.mockReturnValue(unsubscribe);
    const listener = jest.fn();

    const returned = firebaseMessaging.onTokenRefresh(listener);

    expect(mocked.onTokenRefresh).toHaveBeenCalledWith(instance, listener);
    expect(returned).toBe(unsubscribe);
  });
});

describe('registerBackgroundTakeoverHandler (Spec 008 RF-1)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  function registeredHandler(): (message: { data?: Record<string, unknown> }) => Promise<void> {
    return mocked.setBackgroundMessageHandler.mock.calls[0][1] as (message: {
      data?: Record<string, unknown>;
    }) => Promise<void>;
  }

  it('registers the handler against the shared Messaging instance', () => {
    registerBackgroundTakeoverHandler({ launchTakeoverScreen: jest.fn() });

    expect(mocked.setBackgroundMessageHandler).toHaveBeenCalledWith(instance, expect.any(Function));
  });

  it('dispatches a takeover push to the launcher', async () => {
    const launcher = { launchTakeoverScreen: jest.fn(async () => undefined) };

    registerBackgroundTakeoverHandler(launcher);

    await registeredHandler()({
      data: {
        type: 'active_call_takeover',
        callControlId: 'ctrl-1',
        callerNumber: '+51987654343',
        startedAtMs: '1700000000000',
      },
    });

    expect(launcher.launchTakeoverScreen).toHaveBeenCalledWith({
      callControlId: 'ctrl-1',
      callerNumber: '+51987654343',
      startedAtMs: 1_700_000_000_000,
    });
  });

  it('ignores a background push of another type', async () => {
    const launcher = { launchTakeoverScreen: jest.fn(async () => undefined) };

    registerBackgroundTakeoverHandler(launcher);
    await registeredHandler()({ data: { type: 'something_else' } });

    expect(launcher.launchTakeoverScreen).not.toHaveBeenCalled();
  });
});

describe('createLoggingTakeoverLauncher', () => {
  it('resolves without a native screen so the dispatch path never throws', async () => {
    const launcher = createLoggingTakeoverLauncher();

    await expect(
      launcher.launchTakeoverScreen({
        callControlId: 'c',
        callerNumber: '+51987654343',
        startedAtMs: 1,
      }),
    ).resolves.toBeUndefined();
  });
});
