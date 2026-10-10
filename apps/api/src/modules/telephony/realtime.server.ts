import type { IncomingMessage, Server as HttpServer } from 'node:http';

import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';

import {
  ACCESS_TOKEN_TYPE,
  JWT_CLOCK_TOLERANCE_SECONDS,
} from '../auth/strategies/jwt.strategy';
import type { AccessTokenPayload } from '../auth/strategies/jwt.strategy';
import { REALTIME_PATH } from './realtime.constants';
import { attachWebSocketUpgrade } from './ws-upgrade';
import type { UpgradeListener } from './ws-upgrade';
import type {
  TakeoverSignal,
  TakeoverSignalPort,
} from './services/takeover-notification.service';

/**
 * The frame the client receives when a screened call becomes available to take
 * over.
 *
 * The `type` and field names are deliberately identical to the FCM data payload
 * built by {@link BuildTakeoverPushPayload} and to the mobile
 * `ActiveCallTakeoverPayload`. One shape means the app parses a socket frame and
 * a push with the same code, so the two channels cannot drift.
 */
export interface TakeoverAvailableFrame {
  type: 'active_call_takeover';
  callControlId: string;
  callerNumber: string;
  startedAtMs: number;
}

/** Mapped from a {@link TakeoverSignal}; `userId` is routing, not client data. */
export function toTakeoverFrame(signal: TakeoverSignal): TakeoverAvailableFrame {
  return {
    type: 'active_call_takeover',
    callControlId: signal.callControlId,
    callerNumber: signal.callerNumber,
    startedAtMs: signal.startedAtMs,
  };
}

/** Extracts the token from an `Authorization: Bearer <token>` header. */
export function bearerToken(header?: string | string[]): string | null {
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string') {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(value.trim());
  return match ? match[1].trim() : null;
}

/** The signed access-token claims, plus the `exp` this server enforces. */
interface RealtimeTokenPayload extends AccessTokenPayload {
  exp?: number;
}

interface RealtimeConnection {
  userId: number;
  /** Wall-clock instant the presented access token expires. */
  expiresAtMs: number;
}

/** How often expired sockets are swept. The token TTL is 15 minutes. */
export const SESSION_SWEEP_INTERVAL_MS = 60_000;

/**
 * Spec 008 RF-1: the per-user realtime channel (`TakeoverSignalPort`).
 *
 * ## Why a route on the existing port, not a second server
 *
 * It shares the API's HTTP port at {@link REALTIME_PATH}, so the AWS ALB routes
 * it to the same target group as the rest of the API and `/media`. It is
 * deliberately **not** a Nest `@WebSocketGateway` for the same reason as
 * `MediaStreamServer`: the gateway path forces the default Socket.IO adapter to
 * resolve at boot, and every e2e suite boots `AppModule` without one.
 *
 * ## Delivery, not broadcast
 *
 * Telnyx's own call event stream is not user-scoped (see the note it replaces in
 * `telephony-default-ports.ts`), so this server keeps its own registry keyed by
 * `userId` and sends a signal to exactly one user's sockets. A caller's number is
 * never delivered to any other account.
 *
 * ## Auth
 *
 * The upgrade must carry `Authorization: Bearer <access token>`; the access
 * token is the same HS256 credential the REST API uses, verified with the shared
 * secret and the access-token `tokenType`, so a refresh token cannot open a
 * channel. An unauthenticated upgrade is refused with `401` before any state is
 * created. The socket is closed once the token's `exp` passes, so a channel
 * cannot outlive its credential; the client reconnects with a fresh token.
 */
@Injectable()
export class RealtimeServer implements TakeoverSignalPort, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RealtimeServer.name);
  private readonly connections = new Map<WebSocket, RealtimeConnection>();
  private readonly byUser = new Map<number, Set<WebSocket>>();
  // Identity resolved during the upgrade gate, consumed by the connection
  // handler. `ws` passes the same request object to both, so a WeakMap keyed by
  // it avoids re-verifying the token.
  private readonly pending = new WeakMap<IncomingMessage, RealtimeConnection>();
  private server: WebSocketServer | null = null;
  private httpServer: HttpServer | null = null;
  private upgradeListener: UpgradeListener | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly jwtService: JwtService,
    private readonly httpAdapterHost: HttpAdapterHost,
  ) {}

  get activeConnectionCount(): number {
    return this.connections.size;
  }

  connectionCountFor(userId: number): number {
    return this.byUser.get(userId)?.size ?? 0;
  }

  onApplicationBootstrap(): void {
    const httpServer = this.httpAdapterHost.httpAdapter?.getHttpServer?.() as
      | HttpServer
      | undefined;
    if (!httpServer) {
      // Never expected in production and logged rather than thrown so boot is
      // not blocked; the API still serves REST without the realtime channel.
      this.logger.error('No HTTP server available; the realtime WebSocket was not started.');
      return;
    }

    this.httpServer = httpServer;
    this.server = new WebSocketServer({ noServer: true });
    this.server.on('connection', (socket, request) => this.onConnection(socket, request));

    this.upgradeListener = attachWebSocketUpgrade(httpServer, this.server, {
      path: REALTIME_PATH,
      authorize: (request) => this.authorize(request),
    });

    this.sweepTimer = setInterval(
      () => this.closeExpiredConnections(Date.now()),
      SESSION_SWEEP_INTERVAL_MS,
    );
    this.sweepTimer.unref?.();
    this.logger.log(`Realtime WebSocket listening on ${REALTIME_PATH}.`);
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }

    for (const socket of this.connections.keys()) {
      try {
        socket.terminate();
      } catch {
        // The socket is already gone.
      }
    }
    this.connections.clear();
    this.byUser.clear();

    if (this.upgradeListener) {
      this.httpServer?.off('upgrade', this.upgradeListener);
      this.upgradeListener = null;
    }
    this.server?.close();
    this.server = null;
    this.httpServer = null;
  }

  /**
   * RF-1 foreground fast path. Returns true when at least one of the user's
   * sockets accepted the frame, so {@link TakeoverNotificationService} can report
   * `signalled` honestly instead of assuming success.
   */
  async emitTakeoverAvailable(signal: TakeoverSignal): Promise<boolean> {
    const sockets = this.byUser.get(signal.userId);
    if (!sockets || sockets.size === 0) {
      return false;
    }

    const frame = JSON.stringify(toTakeoverFrame(signal));
    let delivered = false;
    for (const socket of sockets) {
      if (socket.readyState === socket.OPEN) {
        try {
          socket.send(frame);
          delivered = true;
        } catch (error) {
          this.logger.warn(
            `Failed to signal user ${signal.userId}: ${(error as Error).message}`,
          );
        }
      }
    }
    return delivered;
  }

  /** Registers a client for a user; called once the upgrade has been authorized. */
  handleConnection(
    socket: WebSocket,
    userId: number,
    expiresAtMs = Number.POSITIVE_INFINITY,
  ): void {
    const identity: RealtimeConnection = { userId, expiresAtMs };
    this.connections.set(socket, identity);

    let sockets = this.byUser.get(userId);
    if (!sockets) {
      sockets = new Set();
      this.byUser.set(userId, sockets);
    }
    sockets.add(socket);

    socket.on('close', () => this.unregister(socket));
    socket.on('error', () => this.unregister(socket));
    this.logger.debug(`Realtime client connected for user ${userId}.`);
  }

  handleDisconnect(socket: WebSocket): void {
    this.unregister(socket);
  }

  /**
   * Closes every connection whose access token has expired and returns how many
   * were closed. Exposed for the sweep and for deterministic tests.
   */
  closeExpiredConnections(nowMs: number): number {
    let closed = 0;
    for (const [socket, identity] of this.connections) {
      if (identity.expiresAtMs <= nowMs) {
        try {
          socket.close(4001, 'token expired');
        } catch {
          // Already closing.
        }
        this.unregister(socket);
        closed++;
      }
    }
    return closed;
  }

  private onConnection(socket: WebSocket, request: IncomingMessage): void {
    const identity = this.pending.get(request);
    this.pending.delete(request);

    if (!identity) {
      // Defensive: authorized upgrades always stash an identity.
      socket.close(4401, 'unauthorized');
      return;
    }
    this.handleConnection(socket, identity.userId, identity.expiresAtMs);
  }

  private authorize(request: IncomingMessage): boolean {
    const token = bearerToken(request.headers.authorization);
    if (!token) {
      return false;
    }

    const secret = this.config.get<string>('JWT_SECRET');
    if (!secret) {
      // Same fail-loud policy as the JWT strategy: an empty secret would verify
      // tokens anyone could forge.
      this.logger.error('JWT_SECRET is not configured; rejecting realtime upgrade.');
      return false;
    }

    try {
      const payload = this.jwtService.verify<RealtimeTokenPayload>(token, {
        secret,
        algorithms: ['HS256'],
        clockTolerance: JWT_CLOCK_TOLERANCE_SECONDS,
      });
      if (payload.tokenType !== ACCESS_TOKEN_TYPE || typeof payload.sub !== 'number') {
        return false;
      }

      this.pending.set(request, {
        userId: payload.sub,
        expiresAtMs:
          typeof payload.exp === 'number' ? payload.exp * 1000 : Number.POSITIVE_INFINITY,
      });
      return true;
    } catch {
      // Bad signature, expired, or malformed: all indistinguishable to the peer.
      return false;
    }
  }

  private unregister(socket: WebSocket): void {
    const identity = this.connections.get(socket);
    if (!identity) {
      return;
    }

    this.connections.delete(socket);
    const sockets = this.byUser.get(identity.userId);
    if (sockets) {
      sockets.delete(socket);
      if (sockets.size === 0) {
        this.byUser.delete(identity.userId);
      }
    }
  }
}
