import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';

import type { WebSocketServer } from 'ws';

import {
  attachWebSocketUpgrade,
  rejectUpgrade,
  upgradeRequestPath,
} from './ws-upgrade';

/** Captures the `'upgrade'` listener so a test can invoke and remove it. */
class FakeHttpServer {
  readonly on = jest.fn((event: string, listener: unknown) => listener);
  readonly off = jest.fn();

  asHttpServer(): HttpServer {
    return this as unknown as HttpServer;
  }
}

class FakeServer {
  readonly handleUpgrade = jest.fn(
    (
      _request: IncomingMessage,
      _socket: Duplex,
      _head: Buffer,
      callback: (webSocket: unknown) => void,
    ) => callback({ OPEN: 1 }),
  );

  readonly emit = jest.fn();

  asServer(): WebSocketServer {
    return this as unknown as WebSocketServer;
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

function request(url: string): IncomingMessage {
  return { url } as IncomingMessage;
}

describe('ws-upgrade (shared WebSocket routing)', () => {
  describe('upgradeRequestPath', () => {
    it('returns the pathname without the query string', () => {
      expect(upgradeRequestPath('/realtime?token=x')).toBe('/realtime');
    });

    it('treats a missing url as root', () => {
      expect(upgradeRequestPath(undefined)).toBe('/');
    });

    it('returns an empty string when the URL cannot be parsed', () => {
      expect(upgradeRequestPath('http://[')).toBe('');
    });
  });

  describe('attachWebSocketUpgrade', () => {
    it('registers an upgrade listener on the HTTP server', () => {
      const http = new FakeHttpServer();
      const server = new FakeServer();

      attachWebSocketUpgrade(http.asHttpServer(), server.asServer(), { path: '/realtime' });

      expect(http.on).toHaveBeenCalledWith('upgrade', expect.any(Function));
    });

    it('ignores an upgrade for a different path', () => {
      const http = new FakeHttpServer();
      const server = new FakeServer();
      const listener = attachWebSocketUpgrade(http.asHttpServer(), server.asServer(), {
        path: '/realtime',
      });

      const socket = new FakeSocket();
      listener(request('/media'), socket.asDuplex(), Buffer.alloc(0));

      expect(server.handleUpgrade).not.toHaveBeenCalled();
      expect(socket.destroyed).toBe(false);
    });

    it('completes the handshake and emits a connection for the matching path', () => {
      const http = new FakeHttpServer();
      const server = new FakeServer();
      const listener = attachWebSocketUpgrade(http.asHttpServer(), server.asServer(), {
        path: '/realtime',
      });

      const upgrade = request('/realtime');
      listener(upgrade, new FakeSocket().asDuplex(), Buffer.alloc(0));

      expect(server.handleUpgrade).toHaveBeenCalledTimes(1);
      expect(server.emit).toHaveBeenCalledWith('connection', { OPEN: 1 }, upgrade);
    });

    it('rejects with 401 and destroys the socket when authorize fails', () => {
      const http = new FakeHttpServer();
      const server = new FakeServer();
      const listener = attachWebSocketUpgrade(http.asHttpServer(), server.asServer(), {
        path: '/realtime',
        authorize: () => false,
      });

      const socket = new FakeSocket();
      listener(request('/realtime'), socket.asDuplex(), Buffer.alloc(0));

      expect(server.handleUpgrade).not.toHaveBeenCalled();
      expect(socket.writes[0]).toContain('401 Unauthorized');
      expect(socket.destroyed).toBe(true);
    });

    it('proceeds when authorize succeeds', () => {
      const http = new FakeHttpServer();
      const server = new FakeServer();
      const listener = attachWebSocketUpgrade(http.asHttpServer(), server.asServer(), {
        path: '/realtime',
        authorize: () => true,
      });

      listener(request('/realtime'), new FakeSocket().asDuplex(), Buffer.alloc(0));

      expect(server.handleUpgrade).toHaveBeenCalledTimes(1);
    });

    it('does not run authorize for a non-matching path', () => {
      const http = new FakeHttpServer();
      const server = new FakeServer();
      const authorize = jest.fn(() => true);
      const listener = attachWebSocketUpgrade(http.asHttpServer(), server.asServer(), {
        path: '/realtime',
        authorize,
      });

      listener(request('/media'), new FakeSocket().asDuplex(), Buffer.alloc(0));

      expect(authorize).not.toHaveBeenCalled();
    });
  });

  describe('rejectUpgrade', () => {
    it('writes a minimal HTTP response and destroys the socket', () => {
      const socket = new FakeSocket();

      rejectUpgrade(socket.asDuplex());

      expect(socket.writes[0]).toBe('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      expect(socket.destroyed).toBe(true);
    });

    it('still destroys the socket when writing throws', () => {
      const socket = new FakeSocket();
      socket.write = () => {
        throw new Error('EPIPE');
      };

      expect(() => rejectUpgrade(socket.asDuplex())).not.toThrow();
      expect(socket.destroyed).toBe(true);
    });
  });
});
