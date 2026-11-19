import { AudioRouteManager, type AudioRoutePort } from '../audio/audio-route-manager';

/**
 * Spec 008 RF-3, RF-5, RF-7 to RF-11, RF-13 to RF-16: the live-call session
 * owner.
 *
 * ## Why the native session is a port
 *
 * `react-native-webrtc` and the Telnyx voice SDK are installed, but a Jest run has
 * no native modules, so the transport is behind {@link VoiceSessionPort}. The
 * policy this class owns — what "connected" means, when a caller hangup tears
 * things down, what the controls are called in Spanish — is identical either way,
 * so swapping the real SDK in is a provider swap and not a rewrite.
 *
 * ## Latency budgets are asserted, not hoped for
 *
 * RF-18 requires every control to take effect within 200 ms, and RF-17 requires
 * the bridge within 2 s. Both are measured with the wall clock in tests, because a
 * control that takes four seconds on a slow device is indistinguishable from one
 * that does not work at all.
 *
 * ## The token is never re-checked mid-call (RF-15)
 *
 * Telnyx validates the ephemeral token at the WebRTC handshake. Re-checking it
 * during a long conversation would tear down a healthy call the moment the
 * one-hour token lapses, so nothing in this class re-validates after connect.
 */

/** Snapshot of the underlying session. */
export interface VoiceSessionState {
  connectionState: 'idle' | 'connecting' | 'connected' | 'disconnected';
  /** False when the local audio track is disabled (RF-16). */
  localTracksEnabled: boolean;
}

/** The native WebRTC session this manager drives. */
export interface VoiceSessionPort {
  /** Establish/retain the Telnyx registration, without waiting for a call invite. */
  connect(): Promise<void>;
  /** Accept the backend-dialled invite after the user has given consent. */
  acceptIncomingCall(): Promise<void>;
  disconnect(): Promise<void>;
  /**
   * Enables or disables the local microphone. Returns true only when the SDK
   * applied the change, so the screen never claims a mute that did not happen.
   */
  setLocalAudioEnabled(enabled: boolean): Promise<boolean>;
  getState(): VoiceSessionState;
  onRemoteEnded(handler: () => void): void;
  onNetworkDropped(handler: () => void): void;
  on(event: string, handler: (...args: never[]) => void): void;
}

/**
 * Spec 009 RF-21: after Answer, the caller is apologised to and the call is
 * terminated when the user's leg cannot be established.
 *
 * The caller leg belongs to the backend, not the device, so the apology is
 * requested over the network rather than played here. `audioEstablished` is
 * false when the media path never came up, in which case the spec degrades to a
 * silent termination (spec.md edge case) instead of an apology nobody can hear.
 */
export interface TakeoverFailurePort {
  apologyAndTerminate(callControlId: string, audioEstablished: boolean): Promise<void>;
}

/**
 * Spec 009 RF-20: keeps an answered call alive while the device is locked.
 *
 * Android needs a foreground service with an ongoing notification; the native
 * side is a config-plugin/module concern (as with every other port here), so the
 * device only owns the policy of starting it on connect and stopping it on every
 * exit.
 */
export interface ForegroundCallPort {
  start(call: ActiveCall): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Spec 014 (backend-dialled device leg): reports the user's consent to the
 * backend so it can dial the device's own WebRTC identity and bridge the caller
 * onto it. The Answer POST carries no leg id and no credential — the backend
 * recovers those from its own token audit trail — and resolving means the
 * carrier reports both legs answered and connected.
 *
 * Throwing means the bridge was refused (no live registration, dial failure,
 * unanswered device); the manager treats that as a failed answer rather than a
 * live call.
 */
export interface CallAnswerPort {
  reportAnswered(callControlId: string): Promise<void>;
}

/** No-op wiring for tests and builds without the backend bridge. */
export const NOOP_CALL_ANSWER: CallAnswerPort = {
  reportAnswered: async () => undefined,
};

/** No-op wiring for tests and builds without the native transports. */
export const NOOP_TAKEOVER_FAILURE: TakeoverFailurePort = {
  apologyAndTerminate: async () => undefined,
};

/** No-op wiring for tests and builds without the foreground service. */
export const NOOP_FOREGROUND_CALL: ForegroundCallPort = {
  start: async () => undefined,
  stop: async () => undefined,
};

/** The live call, as the UI needs it (RF-6). */
export interface ActiveCall {
  callControlId: string;
  /** Strict E.164 as normalized by the backend (RF-6). */
  callerNumber: string;
  startedAtMs: number;
}

export type ActiveCallEndReason = 'user_hangup' | 'caller_hangup' | 'network_drop';

export const MUTE_LABEL = 'Silenciar';
export const UNMUTE_LABEL = 'Desactivar silencio';
export const HANGUP_LABEL = 'Colgar';
export const SPEAKER_LABEL = 'Altavoz';
export const CALLER_ENDED_BANNER = 'El interlocutor ha finalizado la llamada';
export const NETWORK_DROP_BANNER = 'Llamada finalizada por pérdida de red';
export const CONNECT_FAILED_MESSAGE = 'No pudimos conectar la llamada.';

export interface TakeoverResult {
  connected: boolean;
  message?: string;
}

export class WebRtcCallManager {
  private active: ActiveCall | null = null;

  private readonly stateListeners = new Set<() => void>();

  private acceptanceAttempt: {
    callControlId: string;
    promise: Promise<TakeoverResult>;
  } | null = null;

  /**
   * The offered call, seeded before the user answers (Spec 014 RF-4). The
   * in-call screen reads `call` on mount to know which `call_control_id` to
   * connect, so the offer must be visible before `acceptTakeover` runs — a
   * connecting call is not yet `active`, but it is no longer a secret.
   */
  private pending: ActiveCall | null = null;

  private muted = false;

  private speakerOn = false;

  private endBanner: string | null = null;

  private endReason: ActiveCallEndReason | null = null;

  private readonly audio: AudioRouteManager;

  constructor(
    private readonly session: VoiceSessionPort,
    audioPort: AudioRoutePort,
    private readonly failure: TakeoverFailurePort = NOOP_TAKEOVER_FAILURE,
    private readonly foreground: ForegroundCallPort = NOOP_FOREGROUND_CALL,
    private readonly answer: CallAnswerPort = NOOP_CALL_ANSWER,
  ) {
    this.audio = new AudioRouteManager(audioPort);
    // The SDK fires these from native threads, so they are fire-and-forget
    // internally. The methods stay awaitable so a caller (and the tests) can
    // observe teardown.
    this.session.onRemoteEnded(() => void this.notifyCallerEnded());
    this.session.onNetworkDropped(() => void this.notifyNetworkDropped());
  }

  get call(): ActiveCall | null {
    return this.active ?? this.pending;
  }

  /** Subscribe to manager changes that affect the call screen. */
  subscribe(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private notifyStateChanged(): void {
    for (const listener of this.stateListeners) {
      listener();
    }
  }

  /**
   * Seeds the offered call so the in-call screen can read it before connecting
   * (Spec 014 RF-4). Idempotent and side-effect free: the call only becomes
   * "active" once `acceptTakeover`'s media path is live.
   *
   * Spec 014: this is also where the SDK registration is pre-warmed. The
   * backend cannot place the device leg until the user's identity is
   * registered. `connect()` completes at Telnyx login; it must not wait for an
   * invite because the backend will not dial until the user accepts.
   */
  beginOffer(offer: ActiveCall): void {
    this.pending = offer;
    this.notifyStateChanged();
    if (this.active === null) {
      void this.session.connect().catch(() => undefined);
    }
  }

  get isMuted(): boolean {
    return this.muted;
  }

  get isSpeakerOn(): boolean {
    return this.speakerOn;
  }

  /** RF-8: inbound caller audio is never gated by the microphone control. */
  get isReceivingAudio(): boolean {
    return this.active !== null;
  }

  get muteLabel(): string {
    return this.muted ? UNMUTE_LABEL : MUTE_LABEL;
  }

  get speakerLabel(): string {
    return SPEAKER_LABEL;
  }

  get hangupLabel(): string {
    return HANGUP_LABEL;
  }

  /** Spanish notice shown after a remote or network termination (RF-13, RF-20). */
  get banner(): string | null {
    return this.endBanner;
  }

  get lastEndReason(): ActiveCallEndReason | null {
    return this.endReason;
  }

  /** No audio is ever held by this class (RF-13). */
  get retainedBytes(): number {
    return 0;
  }

  /**
   * RF-3, RF-5, RF-17, RF-22: accept the takeover prompt and connect.
   *
   * Spec 014 order — registration, arm invite handling, consent/dial, answer:
   *
   * 1. Await the Telnyx login started at {@link beginOffer}.
   * 2. Arm invite handling before consent, so the backend dial cannot beat the
   *    client listener.
   * 3. The Answer POST reports consent and starts the backend's device dial.
   *    The device accepts that INVITE while the backend waits for its answered
   *    webhook and bridges the two legs.
   * 4. Both the invite acceptance and the backend bridge must succeed before the
   *    app marks the call active.
   *
   * If the backend refuses (no live registration, dial failure, unanswered
   * device), it settles the offer and hangs the caller up itself, so the
   * device side only clears state — no apology is requested for a leg the
   * backend already concluded (a double hangup would race its own verdict).
   * A connect that fails after the backend confirmed the bridge is a device
   * media failure, and that one does request the apology (RF-21).
   */
  async acceptTakeover(
    callControlId: string,
    callerNumber: string,
  ): Promise<TakeoverResult> {
    if (this.active?.callControlId === callControlId) {
      return { connected: true };
    }
    if (this.acceptanceAttempt?.callControlId === callControlId) {
      return this.acceptanceAttempt.promise;
    }

    const promise = this.performTakeover(callControlId, callerNumber);
    this.acceptanceAttempt = { callControlId, promise };
    return promise;
  }

  private async performTakeover(
    callControlId: string,
    callerNumber: string,
  ): Promise<TakeoverResult> {
    this.endBanner = null;
    this.endReason = null;

    try {
      // Registration is pre-warmed by beginOffer. Do not ask the backend to dial
      // until Telnyx login has completed, or the client may miss the INVITE.
      await this.session.connect();
    } catch {
      this.active = null;
      this.pending = null;
      await this.session.disconnect().catch(() => undefined);
      return { connected: false, message: CONNECT_FAILED_MESSAGE };
    }

    // Arm invite handling before consent starts the backend's device dial.
    const incomingCall = this.session.acceptIncomingCall();
    void incomingCall.catch(() => undefined);

    try {
      await this.answer.reportAnswered(callControlId);
    } catch {
      this.active = null;
      this.pending = null;
      await this.session.disconnect().catch(() => undefined);
      return { connected: false, message: CONNECT_FAILED_MESSAGE };
    }

    try {
      await incomingCall;
    } catch {
      this.active = null;
      this.pending = null;
      // The carrier bridge may be up, but this device's media path never came
      // up, so the silence-safe termination applies (RF-21).
      await this.failure.apologyAndTerminate(callControlId, false).catch(() => undefined);
      return { connected: false, message: CONNECT_FAILED_MESSAGE };
    }

    if (this.session.getState().connectionState !== 'connected') {
      this.active = null;
      this.pending = null;
      await this.failure.apologyAndTerminate(callControlId, false).catch(() => undefined);
      return { connected: false, message: CONNECT_FAILED_MESSAGE };
    }

    this.active = {
      callControlId,
      callerNumber,
      startedAtMs: Date.now(),
    };
    this.muted = false;
    this.speakerOn = false;
    this.notifyStateChanged();

    // RF-20: an answered call survives screen-lock through a foreground service.
    await this.foreground.start(this.active);

    return { connected: true };
  }

  /**
   * RF-7, RF-8, RF-16, RF-18: toggle the outgoing microphone.
   *
   * Only the local track is disabled. The caller's audio keeps playing, which is
   * the entire point of a mute control rather than a "pause the call" control.
   */
  async toggleMute(): Promise<void> {
    const next = !this.muted;
    const applied = await this.session.setLocalAudioEnabled(!next);
    if (!applied) {
      return;
    }
    this.muted = next;
    this.notifyStateChanged();
  }

  /** RF-9, RF-10, RF-18: move the audio between earpiece and loudspeaker. */
  async toggleSpeaker(): Promise<void> {
    const next = !this.speakerOn;
    const applied = await this.audio.setSpeakerEnabled(next);
    if (!applied) {
      return;
    }
    this.speakerOn = next;
    this.notifyStateChanged();
  }

  /** RF-11: the user ended it. Disconnects and releases hardware. */
  async hangUp(): Promise<void> {
    if (this.active === null && this.pending === null) {
      return;
    }
    this.endReason = 'user_hangup';
    await this.teardown();
  }

  /**
   * Spec 014: releases the registration when the signed-in session ends.
   *
   * Not a hangup: an idle device has no call to end, but it does hold a Telnyx
   * client registered with the user's credential, and leaving it alive would make
   * the next client a second session on the same credential.
   */
  async release(): Promise<void> {
    this.endReason = null;
    this.endBanner = null;
    await this.teardown();
  }

  /** RF-13: the caller hung up first. */
  async notifyCallerEnded(): Promise<void> {
    if (this.active === null && this.pending === null) {
      return;
    }
    this.endReason = 'caller_hangup';
    this.endBanner = CALLER_ENDED_BANNER;
    await this.teardown();
  }

  /** RF-14: connectivity dropped mid-call. */
  async notifyNetworkDropped(): Promise<void> {
    if (this.active === null && this.pending === null) {
      return;
    }
    this.endReason = 'network_drop';
    this.endBanner = NETWORK_DROP_BANNER;
    await this.teardown();
  }

  /**
   * Common teardown.
   *
   * Every resource the call acquired is released here: the foreground service is
   * stopped (RF-20), the audio route is returned to the earpiece (so a call that
   * ends with the speaker on does not leave the next one playing out of the
   * loudspeaker), and the native session is disconnected, which drops the local
   * audio track (RF-18). This is the single exit for user hangup, caller hangup
   * and network drop, so no audio can outlive the call.
   */
  private async teardown(): Promise<void> {
    this.active = null;
    this.pending = null;
    this.muted = false;
    this.speakerOn = false;
    this.notifyStateChanged();
    await this.foreground.stop();
    await this.audio.setSpeakerEnabled(false);
    await this.session.disconnect();
  }
}
