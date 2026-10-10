import { REALTIME_PATH } from '@moshimoshi/shared';

import {
  resolveRealtimeUrl,
  RealtimeClient,
  type RealtimeSocket,
  type RealtimeSocketFactory,
} from './realtime-client';

class FakeSocket implements RealtimeSocket {
  readyState = 0;
  readonly sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code?: number }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  emit(data: unknown): void {
    this.onmessage?.({ data });
  }

  serverClose(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006 });
  }
}

interface CreatedSocket {
  url: string;
  headers: Record<string, string>;
  socket: FakeSocket;
}

class RecordingFactory implements RealtimeSocketFactory {
  readonly created: CreatedSocket[] = [];
  create(url: string, headers: Record<string, string>): RealtimeSocket {
    const socket = new FakeSocket();
    this.created.push({ url, headers, socket });
    return socket;
  }

  get last(): CreatedSocket | undefined {
    return this.created[this.created.length - 1];
  }
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

const FRAME = {
  type: 'active_call_takeover',
  callControlId: 'ctrl-1',
  callerNumber: '+51999999999',
  startedAtMs: 1_700_000_000_000,
};

describe('resolveRealtimeUrl', () => {
  it('maps http to ws and appends the shared path', () => {
    expect(resolveRealtimeUrl('http://10.0.0.5:8080')).toBe(`ws://10.0.0.5:8080${REALTIME_PATH}`);
  });

  it('maps https to wss so the production upgrade stays encrypted', () => {
    expect(resolveRealtimeUrl('https://api.moshimoshi.app')).toBe(
      `wss://api.moshimoshi.app${REALTIME_PATH}`,
    );
  });

  it('strips trailing slashes so the path does not double up', () => {
    expect(resolveRealtimeUrl('https://api.moshimoshi.app///')).toBe(
      `wss://api.moshimoshi.app${REALTIME_PATH}`,
    );
  });
});

describe('RealtimeClient', () => {
  let factory: RecordingFactory;
  let client: RealtimeClient;

  beforeEach(() => {
    factory = new RecordingFactory();
    client = new RealtimeClient({ socketFactory: factory, baseUrl: 'https://api.example.com' });
  });

  afterEach(() => {
    client.stop();
    jest.useRealTimers();
  });

  it('opens the channel with the Bearer token and reports open (RF-1)', async () => {
    client.start(() => 'access-token');
    await flush();

    expect(factory.created).toHaveLength(1);
    expect(factory.last?.url).toBe(`wss://api.example.com${REALTIME_PATH}`);
    expect(factory.last?.headers).toEqual({ Authorization: 'Bearer access-token' });

    factory.last?.socket.open();
    expect(client.status).toBe('open');
  });

  it('does not open a socket when no token is available', async () => {
    client.start(() => null);
    await flush();

    expect(factory.created).toHaveLength(0);
    expect(client.status).toBe('closed');
  });

  it('delivers an active_call_takeover frame as a takeover payload (RF-4)', async () => {
    const received: unknown[] = [];
    client.onTakeover((payload) => received.push(payload));

    client.start(() => 'token');
    await flush();
    factory.last?.socket.open();
    factory.last?.socket.emit(JSON.stringify(FRAME));

    expect(received).toEqual([
      { callControlId: 'ctrl-1', callerNumber: '+51999999999', startedAtMs: 1_700_000_000_000 },
    ]);
  });

  it('ignores malformed, non-string, and unrelated frames', async () => {
    const handler = jest.fn();
    client.onTakeover(handler);

    client.start(() => 'token');
    await flush();
    const socket = factory.last?.socket;
    socket?.open();

    socket?.emit('not json');
    socket?.emit(JSON.stringify({ type: 'something_else' }));
    socket?.emit(JSON.stringify({ ...FRAME, callControlId: '' }));
    socket?.emit({ type: 'active_call_takeover' });

    expect(handler).not.toHaveBeenCalled();
  });

  it('keeps delivering to later listeners when an earlier one throws', async () => {
    const second = jest.fn();
    client.onTakeover(() => {
      throw new Error('boom');
    });
    client.onTakeover(second);

    client.start(() => 'token');
    await flush();
    factory.last?.socket.open();
    factory.last?.socket.emit(JSON.stringify(FRAME));

    expect(second).toHaveBeenCalledTimes(1);
  });

  it('reconnects after an unexpected close, re-reading the token', async () => {
    jest.useFakeTimers();

    const tokens = ['first-token', 'second-token'];
    client = new RealtimeClient({
      socketFactory: factory,
      baseUrl: 'https://api.example.com',
      reconnectDelaysMs: [500],
    });

    client.start(() => tokens.shift() ?? null);
    await flush();
    factory.last?.socket.open();
    factory.last?.socket.serverClose();

    expect(client.status).toBe('closed');
    expect(factory.created).toHaveLength(1);

    await jest.advanceTimersByTimeAsync(500);

    expect(factory.created).toHaveLength(2);
    expect(factory.last?.headers).toEqual({ Authorization: 'Bearer second-token' });
  });

  it('cancels a pending reconnect on stop', async () => {
    jest.useFakeTimers();

    client = new RealtimeClient({
      socketFactory: factory,
      baseUrl: 'https://api.example.com',
      reconnectDelaysMs: [500],
    });

    client.start(() => 'token');
    await flush();
    factory.last?.socket.serverClose();

    client.stop();
    await jest.advanceTimersByTimeAsync(5_000);

    expect(factory.created).toHaveLength(1);
  });

  it('closes the socket and drops listeners on stop', async () => {
    const handler = jest.fn();
    client.onTakeover(handler);

    client.start(() => 'token');
    await flush();
    const socket = factory.last?.socket;
    socket?.open();

    client.stop();

    expect(socket?.readyState).toBe(3);
    expect(client.status).toBe('closed');

    socket?.emit(JSON.stringify(FRAME));
    expect(handler).not.toHaveBeenCalled();
  });
});
