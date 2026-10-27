import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { TelnyxCallControlService } from './telnyx-call-control.service';

/**
 * Spec 008 RF-2, Spec 009 RF-1, RF-7, RF-19, RF-28: the comfort tone the
 * *caller* hears.
 *
 * When the app offers the user a takeover, the caller must not hear dead air.
 * A standard PBX ringback is played on the inbound leg from the moment the call
 * is answered for pre-screening (Spec 009 RF-1) until one side commits, which is
 * what stops the caller from thinking the call dropped.
 *
 * ## Why the tone URL is configuration, and must be a locally held asset
 *
 * No tone is hardcoded. A hardcoded URL would be an invented, unverified
 * external asset in the repository: if it rotted or was unlicensed the feature
 * would break silently, and there would be no way for an operator to substitute
 * their own recording. Reading it from the environment means the asset is an
 * operational decision with an explicit, checkable configuration value.
 *
 * Spec 009 RF-19 sharpens that: `RINGBACK_TONE_URL` must point at an asset the
 * deployment serves itself, not a third-party host. Offering a call must never
 * depend on reaching an external CDN, so a tone that cannot be fetched degrades
 * to silence rather than failing the call.
 *
 * ## What this class deliberately does not do
 *
 * It holds no audio. It remembers only which call ids currently have a tone
 * playing, which is what lets it stop the right call and never needs to inspect
 * or retain media.
 */

/** Environment key holding the ringback asset URL. */
export const RINGBACK_TONE_ENV = 'RINGBACK_TONE_URL';

/** Environment key holding the goodbye asset URL for an unanswered offer. */
export const NO_ANSWER_AUDIO_ENV = 'NO_ANSWER_AUDIO_URL';

@Injectable()
export class CallComfortAudioService {
  private readonly logger = new Logger(CallComfortAudioService.name);

  /** Calls with a tone currently playing. Ids only, never audio. */
  private readonly ringing = new Set<string>();

  constructor(
    private readonly configService: ConfigService,
    private readonly callControl: TelnyxCallControlService,
  ) {}

  get playingCount(): number {
    return this.ringing.size;
  }

  isPlaying(callControlId: string): boolean {
    return this.ringing.has(callControlId);
  }

  /** Nothing is buffered here, so this is always zero; asserted in tests. */
  get retainedBytes(): number {
    return 0;
  }

  /**
   * RF-2: start looping ringback for a call awaiting the user's decision.
   *
   * Idempotent per call, so a redelivered webhook cannot start a second tone on
   * top of the first.
   *
   * @returns true when Telnyx accepted the playback.
   */
  async playRingbackTone(callControlId: string): Promise<boolean> {
    if (this.ringing.has(callControlId)) {
      return true;
    }

    const audioUrl = this.configService.get<string>(RINGBACK_TONE_ENV);
    if (!audioUrl) {
      // Degrades to silence rather than failing the call: RF-2 is comfort, and a
      // missing asset must not block screening.
      this.logger.warn(
        `${RINGBACK_TONE_ENV} is not configured; the caller will hear silence while prompted.`,
      );
      return false;
    }

    const started = await this.callControl.startPlayback(callControlId, {
      audioUrl,
      // `1` plays the clip once; the asset must loop until the offer concludes,
      // or the caller hears one ring and then dead air for the rest of the window.
      loop: 'infinity',
    });

    if (started) {
      this.ringing.add(callControlId);
    } else {
      this.logger.warn(`Telnyx rejected ringback playback for ${callControlId}.`);
    }

    return started;
  }

  /**
   * RF-2: stop the tone, on answer or on hangup.
   *
   * @returns true when a stop was actually issued.
   */
  async stopRingback(callControlId: string): Promise<boolean> {
    if (!this.ringing.has(callControlId)) {
      return false;
    }

    this.ringing.delete(callControlId);
    return this.callControl.stopPlayback(callControlId);
  }

  /**
   * Spec 009 RF-8, RF-24: the goodbye audio for an offer that expired unanswered.
   *
   * One-shot and untracked: unlike the ringback nothing needs to stop it, because
   * the backend hangs up when the grace window ends and the playback dies with
   * the call. A missing asset degrades to silence, never to a failed hangup.
   *
   * @returns true when Telnyx accepted the playback.
   */
  async playNoAnswerTone(callControlId: string): Promise<boolean> {
    const audioUrl = this.configService.get<string>(NO_ANSWER_AUDIO_ENV);
    if (!audioUrl) {
      this.logger.warn(
        `${NO_ANSWER_AUDIO_ENV} is not configured; concluding the unanswered call without goodbye audio.`,
      );
      return false;
    }

    const started = await this.callControl.startPlayback(callControlId, {
      audioUrl,
      // One play: the clip itself is as long as the grace window.
      loop: 1,
    });

    if (!started) {
      this.logger.warn(`Telnyx rejected the no-answer playback for ${callControlId}.`);
    }

    return started;
  }

  /** Silences every ringing call, for shutdown. */
  async stopAll(): Promise<void> {
    const calls = [...this.ringing];
    this.ringing.clear();

    for (const callControlId of calls) {
      await this.callControl.stopPlayback(callControlId);
    }
  }
}