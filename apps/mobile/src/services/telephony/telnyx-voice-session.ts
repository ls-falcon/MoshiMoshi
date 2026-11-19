import type { VoiceSessionPort, VoiceSessionState } from './webrtc-call-manager';
import { TelnyxSession, type TelnyxCall } from './telnyx-client';

/**
 * Spec 014 Task 3: the real {@link VoiceSessionPort} backed by the Telnyx React
 * Native voice SDK.
 *
 * `connect()` fetches a scoped ephemeral credential through the existing
 * {@link TelnyxSession} (Spec 003 `requestEphemeralToken`) and registers the
 * device. It does not wait for an invite: the backend only dials after consent,
 * so invite waiting belongs to `acceptIncomingCall()` (Spec 014).
 *
 * ## How the device leg arrives
 *
 * This is the Telnyx webrtc demo's receiving model. The backend recovers the
 * user's own WebRTC identity from its token audit trail, dials
 * `sip:<gencred>@sip.telnyx.com` through the Call Control application, and the
 * SDK delivers that dial as a genuine inbound invite on the device's
 * registration. The user's Responder tap is the consent; answering the invite
 * programmatically is executing that consent. No outbound leg is ever placed,
 * so there is no loopback, no `have-local-offer` state to repair, and no
 * self-echo — the caller's audio and the microphone meet inside the carrier's
 * bridge, not inside this device.
 *
 * After consent, the invite is detected from notifications and `activeCalls`
 * polling (both share the `answeredInvites` guard, so it is answered once).
 * The backend owns the Call Control ID from its dial response; the device does
 * not need that ID to accept the WebRTC invite or establish media. The SDK's
 * successful `call.answer()` is the device-side connection signal.
 *
 * ## State mapping is deliberately coarse
 *
 * The SDK reports fine-grained call states; the port only needs "can the manager
 * treat the media path as up". A leg whose Telnyx id has been assigned
 * (ANSWER received) is treated as connected; the SDK's terminal
 * `ended`/`dropped` notifications are split into the port's caller-hangup and
 * network-drop callbacks.
 */

export interface TelnyxVoiceSessionOptions {
  /** Reads the backend access token used to fetch the ephemeral credential. */
  getAccessToken: () => Promise<string | null> | string | null;
  /** Injectable for tests; defaults to a real {@link TelnyxSession}. */
  session?: TelnyxSession;
}

/** How often the inbound invite and the assigned id are polled while connecting. */
const LEG_POLL_MS = 100;

/** Upper bound waiting for the backend's dial to land and the answer to stick. */
const CONNECT_TIMEOUT_MS = 12_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** SDK call states that mean the peer ended the call normally. */
const REMOTE_ENDED_STATES = new Set(['ended', 'hangup', 'hangupReceived']);

/** SDK call states that mean the media path was lost rather than hung up. */
const NETWORK_DROPPED_STATES = new Set(['dropped', 'disconnected', 'reconnectFailed']);

/**
 * Spec 014 diagnostics: three lines that make a failed answer readable.
 *
 * Without them a live call that never bridges looks identical to one the carrier
 * refused, and the only trace is the SDK's own firehose. Kept to the invite, the
 * answer and the end, so a normal call adds almost nothing to the log.
 */
function debug(message: string): void {
  console.log(`[voice] ${message}`);
}

export class TelnyxVoiceSession implements VoiceSessionPort {
  private readonly session: TelnyxSession;

  private state: VoiceSessionState = {
    connectionState: 'idle',
    localTracksEnabled: true,
  };

  private call: TelnyxCall | null = null;

  private legId: string | null = null;

  /**
   * The connect attempt currently in flight. `beginOffer` pre-warms the
   * registration and `acceptTakeover` awaits the same flow, so a repeated
   * `connect()` must return the pending attempt instead of building a second
   * WebSocket registration over it.
   */
  private inflight: Promise<void> | null = null;

  private acceptingInvite = false;

  private acceptInflight: Promise<void> | null = null;

  private inviteGeneration = 0;

  /** Inbound invites this session already answered, keyed by SDK id. */
  private readonly answeredInvites = new Set<unknown>();

  private readonly remoteEndedHandlers = new Set<() => void>();

  private readonly networkDroppedHandlers = new Set<() => void>();

  private readonly rawHandlers = new Set<(...args: never[]) => void>();

  constructor(private readonly options: TelnyxVoiceSessionOptions) {
    this.session = options.session ?? new TelnyxSession();
    this.session.onNotification((notification) => this.handleNotification(notification));
  }

  async connect(): Promise<void> {
    // Registration is independent from a call invite. The invite does not
    // exist until the user consents and the backend dials the device.
    if (this.inflight) {
      return this.inflight;
    }
    // A socket alone is not a usable registration: its credential expires after an
    // hour, and the backend refuses to dial an expired one. Let the session decide,
    // so a stale grant is refreshed on the same call that brings the offer in.
    if (this.session.connected && !this.session.needsRefresh()) {
      return;
    }

    this.inflight = this.register().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async register(): Promise<void> {
    this.state = { connectionState: 'connecting', localTracksEnabled: true };

    try {
      const accessToken = await this.options.getAccessToken();
      if (!accessToken) {
        throw new Error('No authenticated session to place a call');
      }

      await this.session.connect(accessToken);
    } catch (error) {
      this.state = { connectionState: 'idle', localTracksEnabled: true };
      throw error;
    }
  }

  /** Wait for and answer the device leg only after explicit user consent. */
  async acceptIncomingCall(): Promise<void> {
    if (this.acceptInflight) {
      return this.acceptInflight;
    }
    if (this.state.connectionState === 'connected' && this.call) {
      return;
    }

    const generation = ++this.inviteGeneration;
    this.acceptingInvite = true;
    this.answeredInvites.clear();
    this.state = { connectionState: 'connecting', localTracksEnabled: true };
    this.acceptInflight = this.doAcceptIncomingCall(generation).finally(() => {
      this.acceptInflight = null;
      this.acceptingInvite = false;
    });
    return this.acceptInflight;
  }

  private async doAcceptIncomingCall(generation: number): Promise<void> {
    try {
      const call = await this.waitForInboundCall(generation);
      this.call = call;
      await this.answerInbound(call);

      // Call Control correlation belongs to the backend. Some incoming WebRTC
      // SDK flows do not expose that ID on the device call object; requiring it
      // here would tear down an answered, working media leg after a timeout.
      this.legId = call.telnyxCallControlId ?? null;
      this.state = { connectionState: 'connected', localTracksEnabled: true };
    } catch (error) {
      void this.call?.hangup?.();
      this.call = null;
      this.legId = null;
      this.state = { connectionState: 'idle', localTracksEnabled: true };
      throw error;
    }
  }

  /**
   * Waits for the backend's dial to arrive as an inbound invite.
   *
   * Finds the first live inbound invite. A notification may answer it first;
   * `answeredInvites` makes the poll path idempotent.
   */
  private async waitForInboundCall(generation: number): Promise<TelnyxCall> {
    const deadline = Date.now() + CONNECT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (generation !== this.inviteGeneration) {
        throw new Error('Waiting for the device invite was cancelled.');
      }
      // The backend dials the device, so Telnyx reports the leg with
      // `display_direction: 'outbound'`; filtering on `direction` dropped the very
      // invite this wait exists for. Only a finished call is excluded.
      const candidates = this.session.activeCalls.filter(
        (entry) => !REMOTE_ENDED_STATES.has(entry.state ?? '') &&
          !NETWORK_DROPPED_STATES.has(entry.state ?? ''),
      );
      const invite = candidates.find((entry) => this.hasCallControlId(entry)) ?? candidates[0];
      if (invite) {
        debug(`invite ${invite.id} state=${invite.state ?? 'unknown'} adopted`);
        return invite;
      }
      await sleep(LEG_POLL_MS);
    }
    throw new Error('The backend-dialled device leg never arrived.');
  }

  private hasCallControlId(call: TelnyxCall): boolean {
    return Boolean(call.telnyxCallControlId);
  }

  /**
   * Answers an inbound invite exactly once.
   *
   * A stock `answer()` is valid from the SDK's idle state — which an inbound
   * invite is in — so no state repair is needed. Invites answered from the
   * notification path land here too, and the `answeredInvites` guard keeps the
   * second caller (the poll loop, or a duplicate notification) from re-answering.
   */
  private async answerInbound(call: TelnyxCall): Promise<void> {
    if (this.answeredInvites.has(call.id)) {
      return;
    }
    if (typeof call.answer !== 'function') {
      throw new Error('The Telnyx invite cannot be answered by the SDK.');
    }
    this.answeredInvites.add(call.id);
    try {
      await call.answer();
      debug(`answer sent for ${call.id}`);
    } catch (error) {
      this.answeredInvites.delete(call.id);
      debug(`answer failed for ${call.id}: ${(error as Error).message}`);
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    this.inviteGeneration += 1;
    this.acceptingInvite = false;
    try {
      this.call?.hangup?.();
    } catch {
      // Hanging up a leg that already ended is not an error worth surfacing.
    }
    this.call = null;
    this.legId = null;

    await this.session.disconnect();
    this.state = { connectionState: 'disconnected', localTracksEnabled: true };
  }

  async setLocalAudioEnabled(enabled: boolean): Promise<boolean> {
    const call = this.call;
    if (call === null) {
      return false;
    }

    try {
      if (enabled) {
        if (typeof call.unmute !== 'function') {
          return false;
        }
        await call.unmute();
      } else {
        if (typeof call.mute !== 'function') {
          return false;
        }
        await call.mute();
      }
    } catch (error) {
      debug(
        `microphone ${enabled ? 'unmute' : 'mute'} failed: ${(error as Error).message}`,
      );
      return false;
    }

    this.state = { ...this.state, localTracksEnabled: enabled };
    return true;
  }

  getState(): VoiceSessionState {
    return { ...this.state };
  }

  getLocalLegId(): string | null {
    return this.legId;
  }

  getEphemeralToken(): string | null {
    return this.session.credential?.token ?? null;
  }

  onRemoteEnded(handler: () => void): void {
    this.remoteEndedHandlers.add(handler);
  }

  onNetworkDropped(handler: () => void): void {
    this.networkDroppedHandlers.add(handler);
  }

  on(_event: string, handler: (...args: never[]) => void): void {
    this.rawHandlers.add(handler);
  }

  private handleNotification(notification: unknown): void {
    for (const handler of this.rawHandlers) {
      handler(notification as never);
    }

    const notificationType = (notification as { type?: unknown } | null)?.type;
    if (notificationType === 'clientError') {
      debug('the Telnyx socket dropped');
      this.state = {
        connectionState: this.call === null ? 'idle' : 'disconnected',
        localTracksEnabled: true,
      };
      if (this.call !== null) {
        // Spec 008 RF-14: a socket that dies mid-call is a network drop.
        for (const handler of this.networkDroppedHandlers) {
          handler();
        }
      }
      return;
    }

    const call = (notification as { call?: { id?: unknown; state?: unknown } } | null)?.call;
    const callState = call?.state;
    if (typeof callState === 'string' && this.isLiveCall(call?.id)) {
      if (REMOTE_ENDED_STATES.has(callState)) {
        debug(`call ${String(call?.id)} ended by the peer (${callState})`);
        this.state = { connectionState: 'disconnected', localTracksEnabled: true };
        for (const handler of this.remoteEndedHandlers) {
          handler();
        }
      } else if (NETWORK_DROPPED_STATES.has(callState)) {
        debug(`call ${String(call?.id)} lost its media path (${callState})`);
        this.state = { connectionState: 'disconnected', localTracksEnabled: true };
        for (const handler of this.networkDroppedHandlers) {
          handler();
        }
      }
    }

    this.answerDeliveredInvite(notification);
  }

  /**
   * A terminal state is only this session's business when it belongs to the call
   * this session adopted.
   *
   * Before a call is adopted nothing is live, so an earlier call ending must not
   * tear down the invite being waited for — that is how an answered call used to
   * be dropped a second after the tap.
   */
  private isLiveCall(id: unknown): boolean {
    if (this.call === null) {
      return false;
    }
    // The SDK always carries an id on state changes; a payload without one is
    // still attributed to the adopted call, as the raw notification shape is not
    // ours to pin.
    return id === undefined || id === this.call.id;
  }

  /**
   * Answers the backend-dialled invite as soon as it is delivered after consent.
   *
   * Registration alone never answers a call; `acceptingInvite` is armed by the
   * explicit accept action before it asks the backend to dial.
   */
  private answerDeliveredInvite(notification: unknown): void {
    if (!this.acceptingInvite) {
      return;
    }

    const call = (notification as { call?: Record<string, unknown> } | null)?.call;
    if (!call || call.direction !== 'inbound' || typeof call.answer !== 'function') {
      return;
    }

    void this.answerInbound(call as unknown as TelnyxCall).catch(() => undefined);
  }
}
