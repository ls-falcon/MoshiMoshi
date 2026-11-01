import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { WebSocket } from 'ws';

import { ACCESS_TOKEN_TYPE, JWT_CLOCK_TOLERANCE_SECONDS } from '../auth/strategies/jwt.strategy';
import { REALTIME_PATH } from './realtime.constants';
import {
  RealtimeServer,
  bearerToken,
  toTakeoverFrame,
} from './realtime.server';
import type { TakeoverSignal } from './services/takeover-notification.service';

/** Hand-rolled `ws` WebSocket that records sends and lets a test fire events. */
class FakeWebSocket {
  readonly OPEN = 1;
  readyState = 1;
  readonly sent: string[] = [];
  readonly   closeCalls: Array<{ code?: number; reason?: string }> = [];
  pingCalls = 0;
  terminated = false;
  throwOnSend = false;
  private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  on(event: string, handler: (...args: unknown[]) => void): this {
    const list = this.listeners.get(event) ?? [];
    list.push(handler);
    this.listeners.set(event, list);
    return this;
  }

  send(payload: string): void {
    if (this.throwOnSend) {
      throw new Error('send failed');
    }
    this.sent.push(payload);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
  }

  ping(): void {
    this.pingCalls += 1;
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const handler of this.listeners.get(event) ?? []) {
      handler(...args);
    }
  }

  asWebSocket(): WebSocket {
    return this as unknown as WebSocket;
  }
}

class FakeSocket {
  readonly writes: string[] = [];
  destroyed = false;

  write(chunk: string): boolean {
    this.writes.push(chunk);
    return true;
  }

  destroy(): void {
    this.destroyed = true;
  }

  asDuplex(): Duplex {
    return this as unknown as Duplex;
  }
}

/** Private members exercised directly so auth can be tested without a handshake. */
interface RealtimeInternals {
  authorize(request: IncomingMessage): boolean;
  onConnection(socket: WebSocket, request: IncomingMessage): void;
}

function internals(server: RealtimeServer): RealtimeInternals {
  return server as unknown as RealtimeInternals;
}

interface Harness {
  server: RealtimeServer;
  config: { get: jest.Mock };
  jwt: { verify: jest.Mock };
  httpServer: { on: jest.Mock; off: jest.Mock };
}

function createHarness(options: { secret?: string; verify?: unknown } = {}): Harness {
  const secret = options.secret ?? 'unit-test-secret';
  const config = {
    get: jest.fn((key: string) => (key === 'JWT_SECRET' ? secret : undefined)),
  };
  const jwt = { verify: jest.fn().mockReturnValue(options.verify ?? validPayload()) };
  const httpServer = { on: jest.fn(), off: jest.fn() };
  const httpAdapterHost = {
    httpAdapter: { getHttpServer: () => httpServer },
  } as unknown as HttpAdapterHost;

  const server = new RealtimeServer(
    config as unknown as ConfigService,
    jwt as unknown as JwtService,
    httpAdapterHost,
  );
  return { server, config, jwt, httpServer };
}

function validPayload() {
  return {
    sub: 7,
    email: 'user@example.com',
    tokenType: ACCESS_TOKEN_TYPE,
    exp: 1_700_000_900,
  };
}

function request(headers: Record<string, string> = {}, url = REALTIME_PATH): IncomingMessage {
  return { url, headers } as IncomingMessage;
}

function signal(overrides: Partial<TakeoverSignal> = {}): TakeoverSignal {
  return {
    callControlId: 'v3:call-1',
    userId: 7,
    callerNumber: '+51987654321',
    startedAtMs: 1_700_000_000_000,
    ...overrides,
  };
}

describe('RealtimeServer (Spec 008 RF-1)', () => {
  describe('toTakeoverFrame', () => {
    it('maps a signal to the client frame without the routing userId', () => {
      expect(toTakeoverFrame(signal())).toEqual({
        type: 'active_call_takeover',
        callControlId: 'v3:call-1',
        callerNumber: '+51987654321',
        startedAtMs: 1_700_000_000_000,
      });
    });

    it('reuses the FCM payload type so both channels agree', () => {
      expect(toTakeoverFrame(signal()).type).toBe('active_call_takeover');
      expect('userId' in toTakeoverFrame(signal())).toBe(false);
    });

    it('carries identity and the deadline when the signal has them (Spec 016, Spec 009 RF-8)', () => {
      const frame = toTakeoverFrame(
        signal({
          callerIdentity: {
            carrier: 'Claro',
            lineType: 'MOBILE',
            riskScore: 55,
            riskLevel: 'MEDIUM',
          },
          deadlineAtMs: 5_000,
        }),
      );

      expect(frame.callerIdentity).toEqual({
        carrier: 'Claro',
        lineType: 'MOBILE',
        riskScore: 55,
        riskLevel: 'MEDIUM',
      });
      expect(frame.deadlineAtMs).toBe(5_000);
    });
  });

  describe('bearerToken', () => {
    it('extracts the token from a Bearer header', () => {
      expect(bearerToken('Bearer abc.def.ghi')).toBe('abc.def.ghi');
    });

    it('is case-insensitive on the scheme', () => {
      expect(bearerToken('bearer abc')).toBe('abc');
    });

    it('trims surrounding whitespace', () => {
      expect(bearerToken('Bearer   abc   ')).toBe('abc');
    });

    it('uses the first value when the header is repeated', () => {
      expect(bearerToken(['Bearer abc', 'Bearer xyz'])).toBe('abc');
    });

    it('returns null when the header is missing', () => {
      expect(bearerToken(undefined)).toBeNull();
    });

    it('returns null for a non-Bearer scheme', () => {
      expect(bearerToken('Token abc')).toBeNull();
    });

    it('returns null for an empty Bearer value', () => {
      expect(bearerToken('Bearer ')).toBeNull();
    });
  });

  describe('connection registry', () => {
    it('registers a client and counts it for the user', () => {
      const { server } = createHarness();
      server.handleConnection(new FakeWebSocket().asWebSocket(), 7);

      expect(server.activeConnectionCount).toBe(1);
      expect(server.connectionCountFor(7)).toBe(1);
    });

    it('supports several devices on one account', () => {
      const { server } = createHarness();
      const first = new FakeWebSocket();
      const second = new FakeWebSocket();
      server.handleConnection(first.asWebSocket(), 7);
      server.handleConnection(second.asWebSocket(), 7);

      expect(server.connectionCountFor(7)).toBe(2);
      expect(server.activeConnectionCount).toBe(2);
    });

    it('keeps each user in its own set', () => {
      const { server } = createHarness();
      server.handleConnection(new FakeWebSocket().asWebSocket(), 7);
      server.handleConnection(new FakeWebSocket().asWebSocket(), 99);

      expect(server.connectionCountFor(7)).toBe(1);
      expect(server.connectionCountFor(99)).toBe(1);
    });
  });

  describe('lifecycle', () => {
    it('starts the upgrade listener on bootstrap and detaches it on destroy', () => {
      const { server, httpServer } = createHarness();

      server.onApplicationBootstrap();

      expect(httpServer.on).toHaveBeenCalledWith('upgrade', expect.any(Function));

      server.onModuleDestroy();

      expect(httpServer.off).toHaveBeenCalledWith('upgrade', expect.any(Function));
    });

    it('does not throw on bootstrap when no HTTP server exists', () => {
      const config = { get: jest.fn() };
      const jwt = { verify: jest.fn() };
      const httpAdapterHost = {
        httpAdapter: { getHttpServer: () => undefined },
      } as unknown as HttpAdapterHost;
      const server = new RealtimeServer(
        config as unknown as ConfigService,
        jwt as unknown as JwtService,
        httpAdapterHost,
      );

      expect(() => server.onApplicationBootstrap()).not.toThrow();
      expect(server.activeConnectionCount).toBe(0);
    });

    it('terminates every live socket on destroy', () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), 7);

      server.onModuleDestroy();

      expect(socket.terminated).toBe(true);
      expect(server.activeConnectionCount).toBe(0);
      expect(server.connectionCountFor(7)).toBe(0);
    });
  });

  describe('authorize', () => {
    it('rejects an upgrade with no Authorization header', () => {
      const { server } = createHarness();

      expect(internals(server).authorize(request())).toBe(false);
    });

    it('rejects when JWT_SECRET is not configured', () => {
      const { server } = createHarness({ secret: '' });

      expect(
        internals(server).authorize(request({ authorization: 'Bearer abc' })),
      ).toBe(false);
    });

    it('accepts a valid access token', () => {
      const { server, jwt } = createHarness();

      const accepted = internals(server).authorize(
        request({ authorization: 'Bearer abc' }),
      );

      expect(accepted).toBe(true);
      expect(jwt.verify).toHaveBeenCalledWith(
        'abc',
        expect.objectContaining({
          secret: 'unit-test-secret',
          algorithms: ['HS256'],
          clockTolerance: JWT_CLOCK_TOLERANCE_SECONDS,
        }),
      );
    });

    it('rejects a token whose tokenType is not access', () => {
      const { server } = createHarness({
        verify: { ...validPayload(), tokenType: 'refresh' },
      });

      expect(
        internals(server).authorize(request({ authorization: 'Bearer abc' })),
      ).toBe(false);
    });

    it('rejects a token without a numeric subject', () => {
      const { server } = createHarness({ verify: { ...validPayload(), sub: '7' } });

      expect(
        internals(server).authorize(request({ authorization: 'Bearer abc' })),
      ).toBe(false);
    });

    it('rejects when verification throws', () => {
      const config = { get: jest.fn().mockReturnValue('unit-test-secret') };
      const jwt = { verify: jest.fn().mockImplementation(() => { throw new Error('bad sig'); }) };
      const httpAdapterHost = {
        httpAdapter: { getHttpServer: () => ({ on: jest.fn(), off: jest.fn() }) },
      } as unknown as HttpAdapterHost;
      const server = new RealtimeServer(
        config as unknown as ConfigService,
        jwt as unknown as JwtService,
        httpAdapterHost,
      );

      expect(
        internals(server).authorize(request({ authorization: 'Bearer abc' })),
      ).toBe(false);
    });

    it('stores the resolved identity for the connection handler', () => {
      const { server } = createHarness();
      const upgrade = request({ authorization: 'Bearer abc' });

      expect(internals(server).authorize(upgrade)).toBe(true);

      internals(server).onConnection(new FakeWebSocket().asWebSocket(), upgrade);

      expect(server.connectionCountFor(7)).toBe(1);
    });
  });

  describe('emitTakeoverAvailable', () => {
    it('returns false when the user has no connected client', async () => {
      const { server } = createHarness();

      await expect(server.emitTakeoverAvailable(signal())).resolves.toBe(false);
    });

    it('sends the takeover frame and returns true when a client is connected', async () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), 7);

      await expect(server.emitTakeoverAvailable(signal())).resolves.toBe(true);

      expect(socket.sent).toHaveLength(1);
      expect(JSON.parse(socket.sent[0])).toEqual(toTakeoverFrame(signal()));
    });

    it('dismisses the surface with an offer_withdrawn frame (Spec 014 RF-9)', async () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), 7);

      await expect(server.emitOfferWithdrawn(7, 'v3:call-1', 'expired')).resolves.toBe(true);

      expect(JSON.parse(socket.sent[0])).toEqual({
        type: 'offer_withdrawn',
        callControlId: 'v3:call-1',
        reason: 'expired',
      });
    });

    it('skips a socket that is not open', async () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      socket.readyState = 3;
      server.handleConnection(socket.asWebSocket(), 7);

      await expect(server.emitTakeoverAvailable(signal())).resolves.toBe(false);
      expect(socket.sent).toHaveLength(0);
      // A non-open socket is left for the close handler to reap.
      expect(server.connectionCountFor(7)).toBe(1);
    });

    it('delivers to every socket the user has open', async () => {
      const { server } = createHarness();
      const first = new FakeWebSocket();
      const second = new FakeWebSocket();
      server.handleConnection(first.asWebSocket(), 7);
      server.handleConnection(second.asWebSocket(), 7);

      await expect(server.emitTakeoverAvailable(signal())).resolves.toBe(true);

      expect(first.sent).toHaveLength(1);
      expect(second.sent).toHaveLength(1);
    });

    it('never leaks the frame to another user', async () => {
      const { server } = createHarness();
      const other = new FakeWebSocket();
      server.handleConnection(other.asWebSocket(), 99);

      await expect(server.emitTakeoverAvailable(signal())).resolves.toBe(false);

      expect(other.sent).toHaveLength(0);
    });

    it('reports false when the only send throws', async () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      socket.throwOnSend = true;
      server.handleConnection(socket.asWebSocket(), 7);

      await expect(server.emitTakeoverAvailable(signal())).resolves.toBe(false);
    });
  });

  describe('disconnect', () => {
    it('drops the socket from the active set and the user map', () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), 7);

      server.handleDisconnect(socket.asWebSocket());

      expect(server.activeConnectionCount).toBe(0);
      expect(server.connectionCountFor(7)).toBe(0);
    });

    it('unregisters automatically when the socket closes', () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), 7);

      socket.emit('close');

      expect(server.activeConnectionCount).toBe(0);
    });

    it('ignores a disconnect for a socket it never knew', () => {
      const { server } = createHarness();

      expect(() => server.handleDisconnect(new FakeWebSocket().asWebSocket())).not.toThrow();
      expect(server.activeConnectionCount).toBe(0);
    });
  });

  describe('closeExpiredConnections', () => {
    it('closes connections whose token has expired and returns the count', () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), 7, 1_000);

      expect(server.closeExpiredConnections(1_000)).toBe(1);
      expect(socket.closeCalls[0]?.code).toBe(4001);
      expect(server.activeConnectionCount).toBe(0);
    });

    it('keeps connections whose token is still valid', () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), 7, 2_000);

      expect(server.closeExpiredConnections(1_000)).toBe(0);
      expect(socket.closeCalls).toHaveLength(0);
      expect(server.activeConnectionCount).toBe(1);
    });

    it('treats a connection with no expiry as never expiring', () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), 7);

      expect(server.closeExpiredConnections(Number.MAX_SAFE_INTEGER)).toBe(0);
      expect(server.connectionCountFor(7)).toBe(1);
    });
  });

  describe('keepalive', () => {
    it('pings every registered socket and terminates none on the first tick', () => {
      const { server } = createHarness();
      const first = new FakeWebSocket();
      const second = new FakeWebSocket();
      server.handleConnection(first.asWebSocket(), 7);
      server.handleConnection(second.asWebSocket(), 7);

      expect(server.pingAliveConnections()).toBe(0);

      expect(first.pingCalls).toBe(1);
      expect(second.pingCalls).toBe(1);
      expect(first.terminated).toBe(false);
      expect(second.terminated).toBe(false);
    });

    it('terminates a socket that never answers a ping on the next tick', () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), 7);

      server.pingAliveConnections();
      expect(socket.terminated).toBe(false);

      expect(server.pingAliveConnections()).toBe(1);

      expect(socket.terminated).toBe(true);
      expect(server.activeConnectionCount).toBe(0);
      expect(server.connectionCountFor(7)).toBe(0);
    });

    it('keeps a socket that answers with a pong', () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), 7);

      server.pingAliveConnections();
      socket.emit('pong');

      expect(server.pingAliveConnections()).toBe(0);
      expect(socket.terminated).toBe(false);
      expect(socket.pingCalls).toBe(2);
      expect(server.activeConnectionCount).toBe(1);
    });

    it('clears the heartbeat timer on destroy', () => {
      const { server } = createHarness();
      server.handleConnection(new FakeWebSocket().asWebSocket(), 7);
      server.onApplicationBootstrap();

      expect(() => server.onModuleDestroy()).not.toThrow();
      expect(server.activeConnectionCount).toBe(0);
    });
  });

  describe('upgrade integration', () => {
    it('registers an upgrade listener on bootstrap', () => {
      const { server, httpServer } = createHarness();
      server.onApplicationBootstrap();

      expect(httpServer.on).toHaveBeenCalledWith('upgrade', expect.any(Function));

      server.onModuleDestroy();
    });

    it('refuses an unauthenticated upgrade before any state exists', () => {
      const { server, httpServer } = createHarness();
      server.onApplicationBootstrap();
      const listener = httpServer.on.mock.calls[0][1] as (
        request: IncomingMessage,
        socket: Duplex,
        head: Buffer,
      ) => void;

      const socket = new FakeSocket();
      listener(request(), socket.asDuplex(), Buffer.alloc(0));

      expect(socket.writes[0]).toContain('401 Unauthorized');
      expect(socket.destroyed).toBe(true);
      expect(server.activeConnectionCount).toBe(0);

      server.onModuleDestroy();
    });

    it('leaves an upgrade for another path untouched', () => {
      const { server, httpServer } = createHarness();
      server.onApplicationBootstrap();
      const listener = httpServer.on.mock.calls[0][1] as (
        request: IncomingMessage,
        socket: Duplex,
        head: Buffer,
      ) => void;

      const socket = new FakeSocket();
      listener(request({}, '/media'), socket.asDuplex(), Buffer.alloc(0));

      expect(socket.writes).toHaveLength(0);
      expect(socket.destroyed).toBe(false);

      server.onModuleDestroy();
    });
  });
});
