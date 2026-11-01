/**
 * Spec 008 RF-1, RF-4, RF-5: the per-user realtime channel client.
 *
 * The backend offers a screened call by pushing an `active_call_takeover` frame
 * over a WebSocket at {@link REALTIME_PATH}. This client opens that socket while a
 * session is active, authenticates the upgrade with the Bearer access token, and
 * turns the frame into the same payload the FCM path produces
 * (`ActiveCallTakeoverPayload`), so the screen that shows it is written once.
 *
 * The socket itself is a port: the transport is injected, which keeps the parsing
 * and reconnection logic testable without a real network. What remains native is
 * only the default factory, which is the platform `WebSocket`.
 */

import { REALTIME_PATH, isScreeningUpdatePayload } from '@moshimoshi/shared';
import type { ScreeningUpdatePayload } from '@moshimoshi/shared';

import { API_BASE_URL } from '../config/env';
import {
  isActiveCallTakeoverPayload,
  toTakeoverPayload,
  type ActiveCallTakeoverPayload,
} from '../modules/telecom/call-intent';

/**
 * Maps the HTTP(S) API base URL to the WebSocket endpoint.
 *
 * `http` → `ws` and `https` → `wss` (replacing the `http` prefix of `https`
 * yields `wss`), so the scheme is never hand-written per environment.
 */
export function resolveRealtimeUrl(apiBaseUrl: string = API_BASE_URL): string {
  const wsBase = apiBaseUrl.replace(/\/+$/, '').replace(/^http/i, 'ws');
  return `${wsBase}${REALTIME_PATH}`;
}

/** The subset of a WebSocket this client uses, kept structural so tests can fake it. */
export interface RealtimeSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

/** Creates the underlying transport. Implemented by the platform in production. */
export interface RealtimeSocketFactory {
  create(url: string, headers: Record<string, string>): RealtimeSocket;
}

export type RealtimeStatus = 'idle' | 'connecting' | 'open' | 'closed';

/** Returns the Bearer token to authenticate the next (re)connect with. */
export type AccessTokenProvider = () => Promise<string | null> | string | null;

export interface RealtimeClientOptions {
  socketFactory?: RealtimeSocketFactory;
  baseUrl?: string;
  /** Backoff applied after an unexpected close; the last value repeats. */
  reconnectDelaysMs?: readonly number[];
}

const DEFAULT_RECONNECT_DELAYS_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000];

/**
 * The platform connector.
 *
 * React Native's `WebSocket` takes `{ headers }` as its third argument, which the
 * DOM type used for compilation does not model, so the constructor is widened
 * structurally here. This is the only place the global is touched.
 */
function createPlatformSocket(url: string, headers: Record<string, string>): RealtimeSocket {
  const WebSocketCtor = WebSocket as unknown as new (
    url: string,
    protocols: string | string[] | undefined,
    options: { headers: Record<string, string> },
  ) => RealtimeSocket;
  return new WebSocketCtor(url, undefined, { headers });
}

const DEFAULT_SOCKET_FACTORY: RealtimeSocketFactory = { create: createPlatformSocket };

/** Spec 014 RF-9: the frame that closes a surface whose offer is already over. */
export interface OfferWithdrawnUpdate {
  type: 'offer_withdrawn';
  callControlId: string;
  reason: string;
}

function isOfferWithdrawnFrame(value: unknown): value is OfferWithdrawnUpdate {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return record.type === 'offer_withdrawn' && typeof record.callControlId === 'string';
}

/**
 * Opens, parses, and reconnects the per-user realtime channel.
 *
 * Reconnection re-reads the token provider on every attempt, so a token rotated
 * between attempts is picked up without recreating the client.
 */
export class RealtimeClient {
  private readonly takeoverHandlers = new Set<(payload: ActiveCallTakeoverPayload) => void>();
  private readonly screeningHandlers = new Set<(payload: ScreeningUpdatePayload) => void>();
  private readonly withdrawnHandlers = new Set<(update: OfferWithdrawnUpdate) => void>();
  private socket: RealtimeSocket | null = null;
  private tokenProvider: AccessTokenProvider | null = null;
  private stopped = true;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private currentStatus: RealtimeStatus = 'idle';

  constructor(private readonly options: RealtimeClientOptions = {}) {}

  get status(): RealtimeStatus {
    return this.currentStatus;
  }

  /** Registers a takeover listener. Listeners are cleared by {@link stop}. */
  onTakeover(handler: (payload: ActiveCallTakeoverPayload) => void): void {
    this.takeoverHandlers.add(handler);
  }

  /** Spec 018: registers a screening-transcript listener. */
  onScreeningUpdate(handler: (payload: ScreeningUpdatePayload) => void): void {
    this.screeningHandlers.add(handler);
  }

  /** Spec 014 RF-9: registers a listener for an offer the backend already closed. */
  onOfferWithdrawn(handler: (update: OfferWithdrawnUpdate) => void): void {
    this.withdrawnHandlers.add(handler);
  }

  /** Begins connecting and reconnecting until {@link stop} is called. */
  start(getAccessToken: AccessTokenProvider): void {
    this.tokenProvider = getAccessToken;
    this.stopped = false;
    this.attempt = 0;
    void this.open();
  }

  /** Closes the socket, cancels any pending reconnect, and drops listeners. */
  stop(): void {
    this.stopped = true;
    this.tokenProvider = null;
    this.takeoverHandlers.clear();
    this.screeningHandlers.clear();
    this.withdrawnHandlers.clear();

    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const socket = this.socket;
    this.socket = null;
    if (socket !== null) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      try {
        socket.close();
      } catch {
        // A socket that is already gone is not an error worth surfacing.
      }
    }

    this.setStatus('closed');
  }

  private async open(): Promise<void> {
    if (this.stopped || this.socket !== null) {
      return;
    }

    const provider = this.tokenProvider;
    if (provider === null) {
      return;
    }

    let token: string | null;
    try {
      token = await provider();
    } catch {
      token = null;
    }

    if (this.stopped || this.socket !== null) {
      return;
    }

    if (token === null || token.length === 0) {
      this.setStatus('closed');
      return;
    }

    this.setStatus('connecting');

    const factory = this.options.socketFactory ?? DEFAULT_SOCKET_FACTORY;

    let socket: RealtimeSocket;
    try {
      socket = factory.create(resolveRealtimeUrl(this.options.baseUrl), {
        Authorization: `Bearer ${token}`,
      });
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket) {
        return;
      }
      this.attempt = 0;
      this.setStatus('open');
    };
    socket.onmessage = (event) => {
      if (this.socket === socket) {
        this.handleMessage(event.data);
      }
    };
    socket.onerror = () => {
      // A failed connection is always followed by `onclose`, handled there.
    };
    socket.onclose = () => {
      if (this.socket !== socket) {
        return;
      }
      this.socket = null;
      this.scheduleReconnect();
    };
  }

  private handleMessage(data: unknown): void {
    if (typeof data !== 'string') {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }

    if (isScreeningUpdatePayload(parsed)) {
      for (const handler of this.screeningHandlers) {
        try {
          handler(parsed);
        } catch {
          // One faulty subscriber must not break the others.
        }
      }
      return;
    }

    if (isOfferWithdrawnFrame(parsed)) {
      for (const handler of this.withdrawnHandlers) {
        try {
          handler(parsed);
        } catch {
          // One faulty subscriber must not break the others.
        }
      }
      return;
    }

    if (!isActiveCallTakeoverPayload(parsed)) {
      return;
    }

    const payload = toTakeoverPayload(parsed);
    for (const handler of this.takeoverHandlers) {
      try {
        handler(payload);
      } catch {
        // One faulty subscriber must not break the others or kill the socket.
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped) {
      return;
    }

    this.setStatus('closed');

    const delays = this.options.reconnectDelaysMs ?? DEFAULT_RECONNECT_DELAYS_MS;
    const delay = delays[Math.min(this.attempt, delays.length - 1)] ?? 0;
    this.attempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.open();
    }, delay);

    const timer = this.reconnectTimer as unknown as { unref?: () => void };
    timer.unref?.();
  }

  private setStatus(status: RealtimeStatus): void {
    this.currentStatus = status;
  }
}
