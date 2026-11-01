import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import type { WebSocketServer } from 'ws';

/** The `'upgrade'` listener registered on the HTTP server. */
export type UpgradeListener = (
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) => void;

/** Path portion of an upgrade request URL, or '' when it cannot be parsed. */
export function upgradeRequestPath(url?: string): string {
  try {
    return new URL(url ?? '/', 'ws://localhost').pathname;
  } catch {
    return '';
  }
}

export interface WebSocketUpgradeOptions {
  /** Only this path is claimed; every other upgrade is left to another listener. */
  path: string;
  /**
   * Optional gate run before the handshake completes. Returning `false` rejects
   * the upgrade with `401 Unauthorized` and destroys the socket, so an
   * unauthenticated client never reaches `'connection'` or any per-socket state.
   */
  authorize?: (request: IncomingMessage) => boolean;
}

/**
 * Routes upgrades for one path on `httpServer` to `server`.
 *
 * Every WebSocket server in this module shares the API's HTTP port, so several
 * listeners can sit on the same `'upgrade'` event. Each claims a single path and
 * returns early for everything else, which keeps the routing in one tested place
 * instead of duplicated per server. Today the per-user realtime channel is the
 * only such server: the Telnyx media stream was removed with Specs 005/006.
 *
 * @returns the registered listener, so the caller can detach it on shutdown.
 */
export function attachWebSocketUpgrade(
  httpServer: HttpServer,
  server: WebSocketServer,
  options: WebSocketUpgradeOptions,
): UpgradeListener {
  const listener: UpgradeListener = (request, socket, head) => {
    if (upgradeRequestPath(request.url) !== options.path) {
      return;
    }

    if (options.authorize && !options.authorize(request)) {
      rejectUpgrade(socket);
      return;
    }

    server.handleUpgrade(request, socket, head, (webSocket) => {
      server.emit('connection', webSocket, request);
    });
  };

  httpServer.on('upgrade', listener);
  return listener;
}

/** Refuses an upgrade with a minimal HTTP response and closes the socket. */
export function rejectUpgrade(socket: Duplex, status = '401 Unauthorized'): void {
  try {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  } catch {
    // The peer may already be gone; destroying it below is still correct.
  }
  socket.destroy();
}
