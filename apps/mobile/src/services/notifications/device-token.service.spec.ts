import { DeviceTokenSync } from './device-token.service';

/**
 * Drains the microtask queue so `start()`'s fire-and-forget chain settles.
 * Deliberately timer-free: a `setTimeout`-based flush deadlocks under
 * `jest.useFakeTimers()` and the leaked fake-timer state cascades into the
 * following tests.
 */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
};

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
    jest.useFakeTimers();
    try {
      const { sync, api, messaging } = harness({ token: null });

      sync.start();
      await flush();
      // The full retry budget is spent, then the rotation watch is set.
      await jest.advanceTimersByTimeAsync(16_000);

      expect(api.registerDeviceToken).not.toHaveBeenCalled();
      // Still watching: a token can appear later (permission granted, Play updated).
      expect(messaging.onTokenRefresh).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('survives a getToken rejection without registering or throwing', async () => {
    jest.useFakeTimers();
    try {
      const { sync, api, messaging } = harness({ rejectGet: true });

      expect(() => sync.start()).not.toThrow();
      await jest.advanceTimersByTimeAsync(16_000);

      expect(api.registerDeviceToken).not.toHaveBeenCalled();
      expect(messaging.onTokenRefresh).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('retries a failed getToken until the token becomes available (dev cold start)', async () => {
    jest.useFakeTimers();
    try {
      const { sync, api, messaging } = harness({ token: null });
      let reads = 0;
      (messaging.getToken as jest.Mock).mockImplementation(async () => {
        reads += 1;
        if (reads === 1) {
          throw new Error('Play Services not ready');
        }
        return 'device-token-abc';
      });

      sync.start();
      await flush();
      await jest.advanceTimersByTimeAsync(1_000);

      expect(api.registerDeviceToken).toHaveBeenCalledWith('access-token', 'device-token-abc');
    } finally {
      jest.useRealTimers();
    }
  });

  it('never rejects on a failed registration and re-attempts within the budget', async () => {
    jest.useFakeTimers();
    try {
      const { sync, api } = harness();
      api.registerDeviceToken.mockRejectedValue(new Error('network down'));

      sync.start();
      await jest.advanceTimersByTimeAsync(16_000);

      // Bounded: 5 attempts at most (1 s, 2 s, 4 s, 8 s backoff in between).
      expect(api.registerDeviceToken).toHaveBeenCalledTimes(5);
    } finally {
      jest.useRealTimers();
    }
  });

  it('registers as soon as a retrying PATCH finally succeeds', async () => {
    jest.useFakeTimers();
    try {
      const { sync, api } = harness();
      api.registerDeviceToken
        .mockRejectedValueOnce(new Error('network blip'))
        .mockResolvedValueOnce(undefined);

      sync.start();
      await flush();
      await jest.advanceTimersByTimeAsync(1_000);

      expect(api.registerDeviceToken).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('unsubscribes on stop without forgetting the server-side token', async () => {
    const { sync, api, unsubscribe } = harness();

    sync.start();
    await flush();
    await flush();

    await sync.stop();

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(api.clearDeviceToken).not.toHaveBeenCalled();
  });

  it('forgets the token server-side only on explicit sign-out (RF-16)', async () => {
    const { sync, api, unsubscribe } = harness();

    sync.start();
    await flush();
    await flush();

    await sync.forget();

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

  it('does not let a throwing unsubscribe stop the server-side clear on forget', async () => {
    const { sync, api } = harness();
    (sync as unknown as { unsubscribe: () => void }).unsubscribe = () => {
      throw new Error('unsubscribe failed');
    };

    await expect(sync.forget()).resolves.toBeUndefined();
    expect(api.clearDeviceToken).toHaveBeenCalledWith('access-token');
  });
});
