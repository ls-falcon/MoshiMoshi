const mockPost = jest.fn();

// The real SDK requires the native WebRTC transport; the session takes an
// injected factory in tests, so the class is stubbed and never constructed here.
jest.mock('@telnyx/react-native-voice-sdk', () => ({ TelnyxRTC: jest.fn() }));

jest.mock('../../api/client', () => ({
  apiClient: {
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

// eslint-disable-next-line import/first -- must stay after the hoisted jest.mock
import {
  requestEphemeralToken,
  TelnyxSession,
  TELEPHONY_TOKENS_PATH,
  type TelnyxClientOptions,
  type TelnyxRtcClient,
} from './telnyx-client';

class FakeTelnyxClient implements TelnyxRtcClient {
  // Mirrors the native SDK, which exposes `calls` as a Map.
  calls = new Map<string, { id: string }>();
  connect = jest.fn();
  disconnect = jest.fn();
  /** Mirrors the SDK's socket state; undefined counts as connected. */
  connected?: boolean;

  private handlers: Record<string, ((...args: unknown[]) => void)[]> = {};

  on = jest.fn((event: string, handler: (...args: unknown[]) => void) => {
    (this.handlers[event] ??= []).push(handler);
  });

  emit(event: string, payload: unknown): void {
    for (const handler of this.handlers[event] ?? []) {
      handler(payload);
    }
  }
}

function createFactory() {
  const clients: FakeTelnyxClient[] = [];
  const options: TelnyxClientOptions[] = [];

  const createClient = (clientOptions: TelnyxClientOptions): TelnyxRtcClient => {
    options.push(clientOptions);
    const client = new FakeTelnyxClient();
    clients.push(client);
    return client;
  };

  return { createClient, clients, options };
}

const ACCESS_TOKEN = 'backend-access-token';
const EPHEMERAL_TOKEN = 'ephemeral-communication-token';
const VIRTUAL_NUMBER = '+18005550100';
const SIP_USERNAME = 'gencred-mobile-1';

let nowMs = 0;

function makeGrant(ttlMs = 3_600_000) {
  return {
    token: EPHEMERAL_TOKEN,
    expiresAt: new Date(nowMs + ttlMs).toISOString(),
    virtualNumber: VIRTUAL_NUMBER,
    sipUsername: SIP_USERNAME,
  };
}

function resolvedEnvelope(ttlMs = 3_600_000) {
  return { data: { statusCode: 201, data: makeGrant(ttlMs), message: 'ok' } };
}

describe('requestEphemeralToken', () => {
  beforeEach(() => {
    mockPost.mockReset();
    nowMs = 1_000_000;
  });

  it('sends the backend access token as a bearer and unwraps the envelope (RF-1)', async () => {
    const payload = makeGrant();
    mockPost.mockResolvedValue({ data: { statusCode: 201, data: payload, message: 'ok' } });

    await expect(requestEphemeralToken(ACCESS_TOKEN)).resolves.toEqual(payload);
    expect(mockPost).toHaveBeenCalledWith(TELEPHONY_TOKENS_PATH, undefined, {
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
    });
  });

  it('exposes only the ephemeral contract, never a master credential (RF-3)', async () => {
    mockPost.mockResolvedValue(resolvedEnvelope());

    const result = await requestEphemeralToken(ACCESS_TOKEN);

    expect(Object.keys(result).sort()).toEqual([
      'expiresAt',
      'sipUsername',
      'token',
      'virtualNumber',
    ]);
  });
});

describe('TelnyxSession', () => {
  beforeEach(() => {
    mockPost.mockReset();
    nowMs = 1_000_000;
  });

  it('fetches the token before creating and connecting the client (RF-1)', async () => {
    mockPost.mockResolvedValue(resolvedEnvelope());
    const { createClient, clients, options } = createFactory();
    const session = new TelnyxSession({ createClient, now: () => nowMs });

    await session.connect(ACCESS_TOKEN);

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(options[0]).toEqual({ login_token: EPHEMERAL_TOKEN });
    expect(clients).toHaveLength(1);
    expect(clients[0].connect).toHaveBeenCalledTimes(1);
    expect(mockPost.mock.invocationCallOrder[0]).toBeLessThan(
      clients[0].connect.mock.invocationCallOrder[0],
    );
    expect(session.connected).toBe(true);
  });

  it('refreshes the credential when it is close to expiry (Spec 003 RF-12)', async () => {
    mockPost.mockImplementation(async () => ({
      data: { statusCode: 201, data: makeGrant(), message: 'ok' },
    }));
    const { createClient, clients } = createFactory();
    const session = new TelnyxSession({ createClient, now: () => nowMs });

    await session.connect(ACCESS_TOKEN);

    // Four minutes left: inside the refresh margin, still technically valid.
    nowMs += 56 * 60 * 1000;
    await session.connect(ACCESS_TOKEN);

    expect(clients[0].disconnect).toHaveBeenCalledTimes(1);
    expect(clients).toHaveLength(2);
    // A new credential was minted, not the nearly-expired one reused.
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(session.needsRefresh()).toBe(false);
  });

  it('does not refresh while the credential is comfortably valid', async () => {
    mockPost.mockImplementation(async () => ({
      data: { statusCode: 201, data: makeGrant(), message: 'ok' },
    }));
    const { createClient, clients } = createFactory();
    const session = new TelnyxSession({ createClient, now: () => nowMs });

    await session.connect(ACCESS_TOKEN);
    nowMs += 30 * 60 * 1000;
    await session.connect(ACCESS_TOKEN);

    expect(clients).toHaveLength(1);
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('rebuilds a registration whose credential already expired (Spec 003 RF-12)', async () => {
    mockPost.mockImplementation(async () => ({
      data: { statusCode: 201, data: makeGrant(), message: 'ok' },
    }));
    const { createClient, clients } = createFactory();
    const session = new TelnyxSession({ createClient, now: () => nowMs });

    await session.connect(ACCESS_TOKEN);
    // The socket survived the hour, which is exactly the case that used to leave
    // the backend with no live credential to dial.
    nowMs += 61 * 60 * 1000;
    await session.connect(ACCESS_TOKEN);

    expect(clients).toHaveLength(2);
    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  it('does not re-register while connected, preserving the active call leg (RF-9)', async () => {
    mockPost.mockResolvedValue(resolvedEnvelope());
    const { createClient, clients } = createFactory();
    const session = new TelnyxSession({ createClient, now: () => nowMs });

    await session.connect(ACCESS_TOKEN);
    await session.connect(ACCESS_TOKEN);

    expect(clients).toHaveLength(1);
    expect(clients[0].connect).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('rebuilds the registration after the socket dies (Spec 014)', async () => {
    mockPost.mockResolvedValue(resolvedEnvelope());
    const { createClient, clients } = createFactory();
    const session = new TelnyxSession({ createClient, now: () => nowMs });

    await session.connect(ACCESS_TOKEN);
    // What the SDK reports after "Software caused connection abort".
    clients[0].connected = false;

    await session.connect(ACCESS_TOKEN);

    expect(clients[0].disconnect).toHaveBeenCalledTimes(1);
    expect(clients).toHaveLength(2);
    expect(clients[1].connect).toHaveBeenCalledTimes(1);
    expect(session.connected).toBe(true);
  });

  it('reports a dead socket to its listeners', async () => {
    mockPost.mockResolvedValue(resolvedEnvelope());
    const { createClient, clients } = createFactory();
    const session = new TelnyxSession({ createClient, now: () => nowMs });
    const received: unknown[] = [];
    session.onNotification((notification) => received.push(notification));

    await session.connect(ACCESS_TOKEN);
    clients[0].emit('telnyx.client.error', new Error('WebSocket connection error'));

    expect(received).toEqual([{ type: 'clientError' }]);
  });

  it('ignores the close of a client it released on purpose', async () => {
    mockPost.mockResolvedValue(resolvedEnvelope());
    const { createClient, clients } = createFactory();
    const session = new TelnyxSession({ createClient, now: () => nowMs });
    const received: unknown[] = [];
    session.onNotification((notification) => received.push(notification));

    await session.connect(ACCESS_TOKEN);
    const released = clients[0];
    await session.disconnect();
    released.emit('telnyx.client.error', new Error('WebSocket closed'));

    expect(received).toEqual([]);
  });

  it('keeps an established call alive after the token expires (RF-9)', async () => {
    mockPost.mockResolvedValue(resolvedEnvelope(1_000));
    const { createClient, clients } = createFactory();
    const session = new TelnyxSession({ createClient, now: () => nowMs });

    await session.connect(ACCESS_TOKEN);
    clients[0].calls.set('call-1', { id: 'call-1' });

    nowMs += 10 * 60 * 1000;
    clients[0].emit('telnyx.notification', { type: 'callUpdate', call: { state: 'active' } });

    expect(clients[0].disconnect).not.toHaveBeenCalled();
    expect(session.connected).toBe(true);
    expect(session.activeCalls).toEqual([{ id: 'call-1' }]);
  });

  it('forwards SDK notifications to registered listeners (RF-9)', async () => {
    mockPost.mockResolvedValue(resolvedEnvelope());
    const { createClient, clients } = createFactory();
    const session = new TelnyxSession({ createClient, now: () => nowMs });
    const received: unknown[] = [];
    const unsubscribe = session.onNotification((notification) => received.push(notification));

    await session.connect(ACCESS_TOKEN);
    clients[0].emit('telnyx.notification', { type: 'callUpdate' });
    unsubscribe();
    clients[0].emit('telnyx.notification', { type: 'callUpdate' });

    expect(received).toEqual([{ type: 'callUpdate' }]);
  });

  it('reuses an unexpired credential after a network drop (edge case)', async () => {
    mockPost.mockResolvedValue(resolvedEnvelope());
    const { createClient, clients } = createFactory();
    const session = new TelnyxSession({ createClient, now: () => nowMs });

    await session.connect(ACCESS_TOKEN);
    await session.disconnect();
    nowMs += 60_000;

    await session.connect(ACCESS_TOKEN);

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(clients).toHaveLength(2);
  });

  it('requests a fresh credential when the cached one has expired (edge case)', async () => {
    mockPost.mockResolvedValueOnce(resolvedEnvelope(1_000)).mockResolvedValueOnce(resolvedEnvelope());
    const { createClient } = createFactory();
    const session = new TelnyxSession({ createClient, now: () => nowMs });

    await session.connect(ACCESS_TOKEN);
    await session.disconnect();
    nowMs += 5_000;

    await session.connect(ACCESS_TOKEN);

    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  it('tears down only on an explicit disconnect and clears the cache on reset', async () => {
    mockPost.mockResolvedValue(resolvedEnvelope());
    const { createClient, clients } = createFactory();
    const session = new TelnyxSession({ createClient, now: () => nowMs });

    await session.connect(ACCESS_TOKEN);
    await session.disconnect();
    expect(clients[0].disconnect).toHaveBeenCalledTimes(1);

    await session.connect(ACCESS_TOKEN);
    session.reset();
    await session.disconnect();
    await session.connect(ACCESS_TOKEN);

    expect(mockPost).toHaveBeenCalledTimes(2);
  });
});
