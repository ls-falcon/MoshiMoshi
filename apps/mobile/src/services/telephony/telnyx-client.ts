import { TelnyxRTC } from '@telnyx/react-native-voice-sdk';

import type { ApiResponse, EphemeralTelephonyToken } from '@moshimoshi/shared';

import { apiClient } from '../../api/client';

/**
 * Mobile side of Spec 003: request a scoped ephemeral credential from the
 * backend (RF-1) and drive the official Telnyx React Native voice SDK with it
 * (RF-1, RF-9). The browser `@telnyx/webrtc` package is intentionally NOT used:
 * it relies on browser globals and does not provide the native WebRTC transport
 * an Android build needs.
 *
 * Two boundaries keep this module honest:
 *
 *  - Secret isolation (RF-2, RF-3): the only credential that ever crosses into
 *    the app is the short-lived communication token. The master Telnyx API key
 *    is backend-only by construction; nothing here reads it and nothing here
 *    writes any credential to SQLite or secure storage — the grant lives in
 *    memory for the life of the process.
 *  - Session persistence (RF-9): a connected call leg is never torn down by a
 *    token clock. There is deliberately no timer that calls `disconnect()` at
 *    `expiresAt`; Telnyx validates the token during the handshake, so an
 *    established call stands until the user or the peer hangs up. `disconnect`
 *    is only ever an explicit, caller-driven action.
 */

export const TELEPHONY_TOKENS_PATH = '/telephony/tokens';

/**
 * How close to expiry the cached credential may get before a new one is minted.
 *
 * The socket outlives the credential's one-hour lifetime, so an app left open (or
 * parked in recents) kept a registration the backend could no longer dial: the
 * token row had expired and the dial was refused. Five minutes is longer than a
 * re-registration takes and short enough that a token is not minted on every push.
 */
export const GRANT_REFRESH_MARGIN_MS = 5 * 60_000;

/** The slice of a Telnyx call this client exposes to the UI. */
export interface TelnyxCall {
  readonly id: string;
  /** The Telnyx `call_control_id`; the join key the backend bridges on (Spec 014 RF-4). */
  readonly telnyxCallControlId?: string | null;
  /** The SDK call state (`ringing`, `active`, `ended`, `dropped`, …). */
  readonly state?: string;
  /** `inbound` for a call the SDK received; `outbound` for a leg it placed. */
  readonly direction?: 'inbound' | 'outbound';
  /** Accepts an inbound call. Present for delivered invites; absent otherwise. */
  answer?(): void | Promise<void>;
  hangup?(): void;
  mute?(): void;
  unmute?(): void;
}

/**
 * Structural view of the Telnyx client this module depends on. The native SDK
 * exposes `calls` as a `Map`; tolerating both a `Map` and a plain record keeps
 * the seam honest without pinning the adapter to one SDK build.
 *
 * Spec 014 (backend-dialled device leg): the device never places an outbound
 * call. The backend dials the user's own WebRTC identity and the SDK delivers
 * it as a genuine inbound invite, so there is no `newCall` on this seam.
 */
export interface TelnyxRtcClient {
  on(event: string, handler: (...args: unknown[]) => void): void;
  connect(): void | Promise<void>;
  disconnect(): void | Promise<void>;
  /**
   * The SDK's own socket state: `connection !== null && connection.isConnected`.
   * Optional so a test double without it still counts as connected.
   */
  readonly connected?: boolean;
  getActiveCalls?(): TelnyxCall[];
  readonly calls?: Record<string, TelnyxCall> | Map<string, TelnyxCall>;
}

export interface TelnyxClientOptions {
  login_token: string;
}

export type TelnyxClientFactory = (options: TelnyxClientOptions) => TelnyxRtcClient;

/**
 * Requests a fresh ephemeral credential using the caller's backend access
 * token (RF-4). Unwraps the shared `{ statusCode, data, message }` envelope so
 * callers receive only the wire contract, never the transport shape.
 */
export async function requestEphemeralToken(
  accessToken: string,
): Promise<EphemeralTelephonyToken> {
  const response = await apiClient.post<ApiResponse<EphemeralTelephonyToken>>(
    TELEPHONY_TOKENS_PATH,
    undefined,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  return response.data.data;
}

function createTelnyxRtcClient(options: TelnyxClientOptions): TelnyxRtcClient {
  return new TelnyxRTC(options) as unknown as TelnyxRtcClient;
}

export interface TelnyxSessionDependencies {
  /** Injectable for tests; defaults to the real Telnyx React Native client. */
  createClient?: TelnyxClientFactory;
  /** Injectable clock so token expiry is deterministic in tests. */
  now?: () => number;
}

/**
 * Owns the WebRTC registration lifecycle.
 *
 * The credential is fetched before the client is created (RF-1) and cached in
 * memory only while it is unexpired, so a reconnect after a network drop reuses
 * the original token and only re-requests once it has actually lapsed — the
 * behaviour the spec's "client reconnects after network drop" edge case
 * describes.
 */
export class TelnyxSession {
  private client: TelnyxRtcClient | null = null;
  private grant: EphemeralTelephonyToken | null = null;

  private readonly createClient: TelnyxClientFactory;
  private readonly now: () => number;
  private readonly listeners = new Set<(notification: unknown) => void>();

  constructor(dependencies: TelnyxSessionDependencies = {}) {
    this.createClient = dependencies.createClient ?? createTelnyxRtcClient;
    this.now = dependencies.now ?? Date.now;
  }

  /**
   * True only while the client holds a live socket.
   *
   * It used to mean "a client object exists", which stayed true after a socket
   * error — and the SDK never reconnects on its own, so the session looked
   * registered for the rest of the process while every dial was refused as an
   * unknown destination.
   */
  get connected(): boolean {
    const client = this.client;
    if (client === null) {
      return false;
    }
    return client.connected ?? true;
  }

  /**
   * True when the cached credential is about to expire, or already has.
   *
   * Spec 003 RF-12: the credential lives for one hour, and the WebSocket does not
   * care. Without this the session stayed "connected" on a credential the backend
   * could no longer dial, so every direct-ring call after the first hour went to
   * the mailbox.
   */
  needsRefresh(marginMs: number = GRANT_REFRESH_MARGIN_MS): boolean {
    const grant = this.grant;
    if (grant === null) {
      return false;
    }
    const expiresAtMs = Date.parse(grant.expiresAt);
    if (!Number.isFinite(expiresAtMs)) {
      return true;
    }
    return expiresAtMs - this.now() <= marginMs;
  }

  /**
   * The ephemeral credential currently in use, or null when none has been
   * fetched. Spec 014 RF-17: this is the only credential the device ever holds
   * in memory, and it is never reported back to the backend — the backend
   * recovers the identity itself from its own token audit trail.
   */
  get credential(): EphemeralTelephonyToken | null {
    return this.grant;
  }

  get activeCalls(): TelnyxCall[] {
    const client = this.client;
    if (!client) {
      return [];
    }
    if (typeof client.getActiveCalls === 'function') {
      return client.getActiveCalls();
    }
    const calls = client.calls;
    if (calls instanceof Map) {
      return Array.from(calls.values());
    }
    return Object.values(calls ?? {});
  }

  /**
   * Fetches (or reuses) a credential and establishes the registration. Calling it
   * again on a live socket is a no-op, so an in-progress call is never re-signalled
   * (RF-9); calling it after the socket died rebuilds the registration, because the
   * SDK does not do that on its own.
   */
  async connect(accessToken: string): Promise<void> {
    if (this.client !== null) {
      if (this.connected && !this.needsRefresh()) {
        // Idempotent under the RF-9 reusable-registration contract: a second
        // connect while a leg is settling must never re-open the WebSocket.
        return;
      }
      // Either the socket is gone or the credential is about to lapse. Drop the
      // cached grant so a fresh one is minted, release the old client, then
      // rebuild: the SDK refuses a second connection, and two parallel sessions
      // are what makes the gateway punt both.
      this.grant = null;
      await this.disconnect();
    }

    const grant = await this.obtainGrant(accessToken);
    const client = this.createClient({ login_token: grant.token });

    client.on('telnyx.notification', (notification) => this.emit(notification));
    // The SDK emits call state changes on their own event, not as
    // `telnyx.notification`. Without this bridge a remote hangup never reaches
    // the session and the in-call screen stays up.
    client.on('telnyx.call.stateChanged', (call, state) => {
      const id =
        (call as { callId?: string; id?: string } | null)?.callId ??
        (call as { id?: string } | null)?.id;
      this.emit({ type: 'callUpdate', call: { id, state } });
    });
    client.on('telnyx.call.removed', (callId) => {
      this.emit({ type: 'callUpdate', call: { id: callId, state: 'ended' } });
    });
    client.on('telnyx.error', (error) => this.emit(error));
    // The SDK reports a dead socket and then waits for the consumer to act; it
    // never reconnects by itself. Relay it so a live call ends cleanly, and so the
    // next `connect()` knows to rebuild the registration.
    client.on('telnyx.client.error', () => {
      if (this.client !== client) {
        // A deliberate disconnect; the error is the close we asked for.
        return;
      }
      this.emit({ type: 'clientError' });
    });

    this.client = client;
    await client.connect();
  }

  /** Registers a call/notification listener; returns an unsubscribe function. */
  onNotification(listener: (notification: unknown) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Explicit teardown (user hangs up or signs out). The unexpired grant is kept
   * so an immediate reconnect does not burn a token request. Never invoked by a
   * timer, which is what keeps RF-9 true.
   */
  async disconnect(): Promise<void> {
    const client = this.client;
    this.client = null;
    if (client) {
      await client.disconnect();
    }
  }

  /** Clears the cached credential too, for a full sign-out. */
  reset(): void {
    this.grant = null;
  }

  private async obtainGrant(accessToken: string): Promise<EphemeralTelephonyToken> {
    if (this.grant && Date.parse(this.grant.expiresAt) > this.now()) {
      return this.grant;
    }
    this.grant = await requestEphemeralToken(accessToken);
    return this.grant;
  }

  private emit(notification: unknown): void {
    for (const listener of this.listeners) {
      listener(notification);
    }
  }
}
