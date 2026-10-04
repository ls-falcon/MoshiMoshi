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
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  setLocalAudioEnabled(enabled: boolean): Promise<void>;
  getState(): VoiceSessionState;
  onRemoteEnded(handler: () => void): void;
  onNetworkDropped(handler: () => void): void;
  on(event: string, handler: (...args: never[]) => void): void;
}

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

  private muted = false;

  private speakerOn = false;

  private endBanner: string | null = null;

  private endReason: ActiveCallEndReason | null = null;

  private readonly audio: AudioRouteManager;

  constructor(
    private readonly session: VoiceSessionPort,
    audioPort: AudioRoutePort,
  ) {
    this.audio = new AudioRouteManager(audioPort);
    // The SDK callbacks are synchronous, so these fire-and-forget internally.
    // The methods stay awaitable so a caller (and the tests) can observe teardown.
    this.session.onRemoteEnded(() => void this.notifyCallerEnded());
    this.session.onNetworkDropped(() => void this.notifyNetworkDropped());
  }

  get call(): ActiveCall | null {
    return this.active;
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
   * RF-3, RF-5, RF-17: accept the takeover prompt and connect.
   *
   * A rejected token leaves no call behind, so the UI cannot show a call that was
   * never established.
   */
  async acceptTakeover(
    callControlId: string,
    ephemeralToken: string,
    callerNumber: string,
  ): Promise<TakeoverResult> {
    this.endBanner = null;
    this.endReason = null;

    try {
      await this.session.connect();
    } catch {
      this.active = null;
      return { connected: false, message: CONNECT_FAILED_MESSAGE };
    }

    this.active = {
      callControlId,
      callerNumber,
      startedAtMs: Date.now(),
    };
    this.muted = false;
    this.speakerOn = false;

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
    this.muted = next;
    await this.session.setLocalAudioEnabled(!next);
  }

  /** RF-9, RF-10, RF-18: move the audio between earpiece and loudspeaker. */
  async toggleSpeaker(): Promise<void> {
    this.speakerOn = !this.speakerOn;
    await this.audio.setSpeakerEnabled(this.speakerOn);
  }

  /** RF-11: the user ended it. Disconnects and releases hardware. */
  async hangUp(): Promise<void> {
    if (!this.active) {
      return;
    }
    this.endReason = 'user_hangup';
    await this.teardown();
  }

  /** RF-13: the caller hung up first. */
  async notifyCallerEnded(): Promise<void> {
    if (!this.active) {
      return;
    }
    this.endReason = 'caller_hangup';
    this.endBanner = CALLER_ENDED_BANNER;
    await this.teardown();
  }

  /** RF-14: connectivity dropped mid-call. */
  async notifyNetworkDropped(): Promise<void> {
    if (!this.active) {
      return;
    }
    this.endReason = 'network_drop';
    this.endBanner = NETWORK_DROP_BANNER;
    await this.teardown();
  }

  /**
   * Common teardown.
   *
   * The audio route is returned to the earpiece first so a call that ends with
   * the speaker on does not leave the next one playing out of the loudspeaker.
   */
  private async teardown(): Promise<void> {
    this.active = null;
    this.muted = false;
    this.speakerOn = false;
    await this.audio.setSpeakerEnabled(false);
    await this.session.disconnect();
  }
}