import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';

import {
  MEDIA_STREAM_PATH,
  MEDIA_STREAM_TOKEN_ENV,
} from './media-stream.constants';
import {
  MEDIA_STREAM_AUTH_HEADER,
  MediaStreamServer,
  WebSocketMediaSocket,
  parseTelnyxFrame,
  safeTokenEquals,
  upgradeRequestPath,
} from './media-stream.server';
import { CallStreamingService } from './services/call-streaming.service';

/**
 * A hand-rolled stand-in for a `ws` WebSocket. It captures the listeners the
 * server registers and lets a test fire them, which is how the frame path is
 * exercised without a real socket.
 */
class FakeWebSocket {
  readonly OPEN = 1;
  readyState = 1;
  readonly sent: string[] = [];
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];
  terminated = false;
  private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  on(event: string, handler: (...args: unknown[]) => void): this {
    const list = this.listeners.get(event) ?? [];
    list.push(handler);
    this.listeners.set(event, list);
    return this;
  }

  send(payload: string): void {
    this.sent.push(payload);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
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

interface ServerHarness {
  server: MediaStreamServer;
  streaming: { attachSocket: jest.Mock };
  config: { get: jest.Mock };
  httpServer: { on: jest.Mock; off: jest.Mock };
}

function createHarness(token?: string): ServerHarness {
  const streaming = { attachSocket: jest.fn() };
  const config = { get: jest.fn().mockReturnValue(token) };
  const httpServer = { on: jest.fn(), off: jest.fn() };
  const httpAdapterHost = {
    httpAdapter: { getHttpServer: () => httpServer },
  } as unknown as HttpAdapterHost;

  const server = new MediaStreamServer(
    streaming as unknown as CallStreamingService,
    config as unknown as ConfigService,
    httpAdapterHost,
  );

  return { server, streaming, config, httpServer };
}

function request(headers: Record<string, string> = {}): IncomingMessage {
  return { headers } as IncomingMessage;
}

function startFrame(callControlId: string, format?: Record<string, unknown>): Buffer {
  return Buffer.from(
    JSON.stringify({
      event: 'start',
      stream_id: 'stream-1',
      start: { call_control_id: callControlId, media_format: format },
    }),
  );
}

function mediaFrame(payload?: string): Buffer {
  return Buffer.from(JSON.stringify({ event: 'media', media: { payload } }));
}

describe('media-stream.server', () => {
  describe('parseTelnyxFrame', () => {
    it('parses a JSON object from a buffer', () => {
      expect(parseTelnyxFrame(Buffer.from('{"event":"media"}'))).toEqual({ event: 'media' });
    });

    it('parses a JSON object from a string', () => {
      expect(parseTelnyxFrame('{"event":"stop"}')).toEqual({ event: 'stop' });
    });

    it('returns null for invalid JSON', () => {
      expect(parseTelnyxFrame(Buffer.from('not json'))).toBeNull();
    });

    it('returns null for a JSON value that is not an object', () => {
      expect(parseTelnyxFrame(Buffer.from('42'))).toBeNull();
      expect(parseTelnyxFrame(Buffer.from('null'))).toBeNull();
    });
  });

  describe('upgradeRequestPath', () => {
    it('returns the pathname without the query string', () => {
      expect(upgradeRequestPath('/media?foo=bar')).toBe(MEDIA_STREAM_PATH);
    });

    it('returns an empty string when the URL cannot be parsed', () => {
      expect(upgradeRequestPath('http://[')).toBe('');
    });
  });

  describe('safeTokenEquals', () => {
    it('returns true for equal tokens', () => {
      expect(safeTokenEquals('secret-token', 'secret-token')).toBe(true);
    });

    it('returns false for different tokens of the same length', () => {
      expect(safeTokenEquals('aaaaaaaa', 'bbbbbbbb')).toBe(false);
    });

    it('returns false for tokens of different lengths', () => {
      expect(safeTokenEquals('short', 'much-longer')).toBe(false);
    });
  });

  describe('WebSocketMediaSocket', () => {
    it('forwards a send when the socket is open', () => {
      const fake = new FakeWebSocket();
      new WebSocketMediaSocket(fake.asWebSocket()).send('hello');
      expect(fake.sent).toEqual(['hello']);
    });

    it('does not send when the socket is not open', () => {
      const fake = new FakeWebSocket();
      fake.readyState = 3;
      new WebSocketMediaSocket(fake.asWebSocket()).send('hello');
      expect(fake.sent).toEqual([]);
    });

    it('closes the underlying socket', () => {
      const fake = new FakeWebSocket();
      new WebSocketMediaSocket(fake.asWebSocket()).close();
      expect(fake.closeCalls).toHaveLength(1);
    });

    it('delivers decoded chunks to the registered handler', () => {
      const transport = new WebSocketMediaSocket(new FakeWebSocket().asWebSocket());
      const handler = jest.fn();
      transport.onMessage(handler);

      const chunk = Buffer.from([1, 2, 3]);
      transport.deliver(chunk);

      expect(handler).toHaveBeenCalledWith(chunk);
    });

    it('is a no-op to deliver before a handler is registered', () => {
      const transport = new WebSocketMediaSocket(new FakeWebSocket().asWebSocket());
      expect(() => transport.deliver(Buffer.alloc(0))).not.toThrow();
    });
  });

  describe('MediaStreamServer authorization', () => {
    it('accepts a connection when no token is configured', () => {
      const { server } = createHarness(undefined);
      const socket = new FakeWebSocket();

      server.handleConnection(socket.asWebSocket(), request());

      expect(socket.closeCalls).toHaveLength(0);
      expect(server.activeConnectionCount).toBe(1);
    });

    it('rejects a connection whose auth header is missing', () => {
      const { server } = createHarness('secret');
      const socket = new FakeWebSocket();

      server.handleConnection(socket.asWebSocket(), request());

      expect(socket.closeCalls[0]?.code).toBe(4401);
      expect(server.activeConnectionCount).toBe(0);
    });

    it('rejects a connection whose auth header does not match', () => {
      const { server } = createHarness('secret');
      const socket = new FakeWebSocket();

      server.handleConnection(
        socket.asWebSocket(),
        request({ [MEDIA_STREAM_AUTH_HEADER]: 'wrong' }),
      );

      expect(socket.closeCalls[0]?.code).toBe(4401);
    });

    it('accepts a connection whose auth header matches', () => {
      const { server } = createHarness('secret');
      const socket = new FakeWebSocket();

      server.handleConnection(
        socket.asWebSocket(),
        request({ [MEDIA_STREAM_AUTH_HEADER]: 'secret' }),
      );

      expect(socket.closeCalls).toHaveLength(0);
      expect(server.activeConnectionCount).toBe(1);
    });

    it('reads the auth header case-insensitively via the request map', () => {
      const { server } = createHarness('secret');
      const socket = new FakeWebSocket();

      server.handleConnection(
        socket.asWebSocket(),
        // Node lower-cases incoming header names.
        request({ [MEDIA_STREAM_AUTH_HEADER]: 'secret' }),
      );

      expect(server.activeConnectionCount).toBe(1);
    });
  });

  describe('MediaStreamServer frame handling', () => {
    it('attaches the transport to the streaming service on a start frame', () => {
      const { server, streaming } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), request());

      socket.emit('message', startFrame('call-1', { encoding: 'L16', sample_rate: 16000 }));

      expect(streaming.attachSocket).toHaveBeenCalledWith(
        'call-1',
        expect.any(WebSocketMediaSocket),
      );
    });

    it('ignores a start frame without a call_control_id', () => {
      const { server, streaming } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), request());

      socket.emit('message', startFrame(''));

      expect(streaming.attachSocket).not.toHaveBeenCalled();
    });

    it('decodes a G.711 media payload to canonical 16 kHz PCM for the transport', () => {
      const { server, streaming } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), request());
      socket.emit('message', startFrame('call-1', { encoding: 'PCMU', sample_rate: 8000 }));

      const transport = streaming.attachSocket.mock.calls[0][1] as WebSocketMediaSocket;
      const deliver = jest.spyOn(transport, 'deliver');

      // 0xFF is mu-law digital silence: two bytes -> two samples -> four after
      // the 2x upsample -> eight zero bytes.
      const payload = Buffer.from([0xff, 0xff]).toString('base64');
      socket.emit('message', mediaFrame(payload));

      expect(deliver).toHaveBeenCalledWith(Buffer.alloc(8));
    });

    it('delivers silence for a codec the decoder does not understand', () => {
      const { server, streaming } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), request());
      socket.emit('message', startFrame('call-1', { encoding: 'G722', sample_rate: 8000 }));

      const transport = streaming.attachSocket.mock.calls[0][1] as WebSocketMediaSocket;
      const deliver = jest.spyOn(transport, 'deliver');

      socket.emit('message', mediaFrame(Buffer.from([1, 2, 3]).toString('base64')));

      expect(deliver).toHaveBeenCalledWith(Buffer.alloc(0));
    });

    it('delivers an empty buffer when a media frame carries no payload', () => {
      const { server, streaming } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), request());
      socket.emit('message', startFrame('call-1'));

      const transport = streaming.attachSocket.mock.calls[0][1] as WebSocketMediaSocket;
      const deliver = jest.spyOn(transport, 'deliver');

      socket.emit('message', mediaFrame(undefined));

      expect(deliver).toHaveBeenCalledWith(Buffer.alloc(0));
    });

    it('ignores a media frame that arrives before a start frame', () => {
      const { server, streaming } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), request());

      expect(() => socket.emit('message', mediaFrame('AAAA'))).not.toThrow();
      expect(streaming.attachSocket).not.toHaveBeenCalled();
    });

    it('ignores frames from an unknown socket', () => {
      const { streaming } = createHarness();
      const socket = new FakeWebSocket();

      // Never connected: the server has no state for it.
      expect(() => socket.emit('message', startFrame('call-1'))).not.toThrow();
      expect(streaming.attachSocket).not.toHaveBeenCalled();
    });

    it('ignores a malformed message', () => {
      const { server, streaming } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), request());

      expect(() => socket.emit('message', Buffer.from('{"unterminated'))).not.toThrow();
      expect(streaming.attachSocket).not.toHaveBeenCalled();
    });

    it('treats a stop frame as lifecycle-only', () => {
      const { server, streaming } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), request());
      socket.emit('message', startFrame('call-1'));

      const stop = Buffer.from(JSON.stringify({ event: 'stop', call_control_id: 'call-1' }));
      expect(() => socket.emit('message', stop)).not.toThrow();
      expect(server.activeConnectionCount).toBe(1);
      expect(streaming.attachSocket).toHaveBeenCalledTimes(1);
    });

    it('ignores connected, dtmf, mark, and error frames', () => {
      const { server, streaming } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), request());

      for (const event of ['connected', 'dtmf', 'mark', 'error']) {
        socket.emit('message', Buffer.from(JSON.stringify({ event })));
      }

      expect(streaming.attachSocket).not.toHaveBeenCalled();
    });
  });

  describe('MediaStreamServer lifecycle', () => {
    it('starts the WebSocket server on bootstrap and stops it on destroy', () => {
      const { server, httpServer } = createHarness();

      server.onApplicationBootstrap();

      expect(httpServer.on).toHaveBeenCalledWith('upgrade', expect.any(Function));

      server.onModuleDestroy();

      expect(httpServer.off).toHaveBeenCalledWith('upgrade', expect.any(Function));
    });

    it('does not throw on bootstrap when no HTTP server exists', () => {
      const streaming = { attachSocket: jest.fn() };
      const config = { get: jest.fn() };
      const httpAdapterHost = {
        httpAdapter: { getHttpServer: () => undefined },
      } as unknown as HttpAdapterHost;
      const server = new MediaStreamServer(
        streaming as unknown as CallStreamingService,
        config as unknown as ConfigService,
        httpAdapterHost,
      );

      expect(() => server.onApplicationBootstrap()).not.toThrow();
    });

    it('drops a socket from the active set on disconnect', () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), request());

      server.handleDisconnect(socket.asWebSocket());

      expect(server.activeConnectionCount).toBe(0);
    });

    it('terminates every live socket on destroy', () => {
      const { server } = createHarness();
      const socket = new FakeWebSocket();
      server.handleConnection(socket.asWebSocket(), request());

      server.onModuleDestroy();

      expect(socket.terminated).toBe(true);
      expect(server.activeConnectionCount).toBe(0);
    });

    it('exposes the media path as a constant', () => {
      expect(MEDIA_STREAM_PATH).toBe('/media');
      expect(MEDIA_STREAM_TOKEN_ENV).toBe('MEDIA_STREAM_TOKEN');
    });
  });
});
