import { DeviceTokenSync } from './device-token.service';

/** Drains the microtask queue so `start()`'s fire-and-forget chain settles. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function harness(options: { token?: string | null; rejectGet?: boolean } = {}) {
  const listeners: ((token: string) => void)[] = [];
  const unsubscribe = jest.fn();

  const token =
    options.token === undefined ? 'device-token-abc' : options.token;

  const messaging = {
    requestPermission: jest.fn(async () => true),
    getToken: options.rejectGet === undefined
      ? jest.fn(async () => token)
      : jest.fn(async () => Promise.reject(new Error('no Play Services'))),
    onTokenRefresh: jest.fn((listener: (value: string) => void) => {
      listeners.push(listener);
      return unsubscribe;
    }),
  };

  const api = {
    registerDeviceToken: jest.fn(async () => undefined),
    clearDeviceToken: jest.fn(async () => undefined),
  };

  const sync = new DeviceTokenSync('access-token', messaging, api);
  return { sync, messaging, api, listeners, unsubscribe };
}

describe('DeviceTokenSync (Spec 009 RF-13, RF-16)', () => {
  it('registers the current token on start, scoped to the session token', async () => {
    const { sync, api } = harness();

    sync.start();
    await flush();
    await flush();

    expect(api.registerDeviceToken).toHaveBeenCalledWith('access-token', 'device-token-abc');
  });

  it('subscribes to rotations and re-registers the new token (RF-13)', async () => {
    const { sync, api, listeners } = harness();

    sync.start();
    await flush();
    await flush();

    expect(listeners).toHaveLength(1);
    listeners[0]('rotated-token');
    await flush();

    expect(api.registerDeviceToken).toHaveBeenLastCalledWith('access-token', 'rotated-token');
  });

  it('waits for a token rather than failing when none is available yet', async () => {
    const { sync, api, messaging } = harness({ token: null });

    sync.start();
    await flush();
    await flush();

    expect(api.registerDeviceToken).not.toHaveBeenCalled();
    // Still watching: a token can appear later (permission granted, Play updated).
    expect(messaging.onTokenRefresh).toHaveBeenCalledTimes(1);
  });

  it('survives a getToken rejection without registering or throwing', async () => {
    const { sync, api } = harness({ rejectGet: true });

    expect(() => sync.start()).not.toThrow();
    await flush();
    await flush();

    expect(api.registerDeviceToken).not.toHaveBeenCalled();
  });

  it('never rejects on a failed registration', async () => {
    const { sync, api } = harness();
    api.registerDeviceToken.mockRejectedValue(new Error('network down'));

    sync.start();
    await flush();
    await flush();
    await flush();
    // The failure is swallowed; a broken push must not surface as an app error.
    expect(api.registerDeviceToken).toHaveBeenCalled();
  });

  it('unsubscribes and forgets the token server-side on stop (RF-16)', async () => {
    const { sync, api, unsubscribe } = harness();

    sync.start();
    await flush();
    await flush();

    await sync.stop();

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(api.clearDeviceToken).toHaveBeenCalledWith('access-token');
  });

  it('ignores a late token that resolves after stop, so a signed-out device is not re-registered', async () => {
    let resolveToken: (value: string) => void = () => undefined;
    const messaging = {
      requestPermission: jest.fn(async () => true),
      getToken: jest.fn(
        () => new Promise<string>((resolve) => {
          resolveToken = resolve;
        }),
      ),
      onTokenRefresh: jest.fn(() => () => {}),
    };
    const api = {
      registerDeviceToken: jest.fn(async () => undefined),
      clearDeviceToken: jest.fn(async () => undefined),
    };
    const sync = new DeviceTokenSync('access-token', messaging, api);

    sync.start();
    await sync.stop();

    resolveToken('late-token');
    await flush();
    await flush();

    expect(api.registerDeviceToken).not.toHaveBeenCalled();
    expect(messaging.onTokenRefresh).not.toHaveBeenCalled();
  });

  it('does not let a throwing unsubscribe stop the server-side clear', async () => {
    const { sync, api } = harness();
    (sync as unknown as { unsubscribe: () => void }).unsubscribe = () => {
      throw new Error('unsubscribe failed');
    };

    await expect(sync.stop()).resolves.toBeUndefined();
    expect(api.clearDeviceToken).toHaveBeenCalledWith('access-token');
  });
});
