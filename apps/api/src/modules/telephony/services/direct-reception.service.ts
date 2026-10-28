import { Injectable, Logger } from '@nestjs/common';

import { ActiveCallService } from './active-call.service';
import { CallComfortAudioService } from './call-comfort-audio.service';
import { DeviceSipBridgeService } from './device-sip-bridge.service';
import { VoicemailService } from './voicemail.service';

/**
 * Spec 017 RF-1, RF-4, RF-5, RF-8, RF-12: direct reception at signalling.
 *
 * A whitelisted call — and, since Spec 020, an unknown call inside a `DIRECT_RING`
 * window — must ring the device without the assistant. The cloud therefore places
 * the device leg as soon as the verdict is known: the caller hears ringback while
 * the dial is outstanding, the answer is the user's native accept (there is no
 * consent POST, RF-5), and the caller is bridged onto the dialled leg.
 *
 * ## Why this is fire-and-forget
 *
 * The webhook that triggers it must be acknowledged well before a ring can be
 * answered: waiting for the 30-second ring here would hold the carrier's request
 * open. `start` is therefore called without `await`, and every failure is resolved
 * inside it — a dial that never answers or cannot be placed hands the caller to
 * the mailbox, which is what keeps the caller from being dropped (RF-12).
 *
 * ## The window is not the offer window
 *
 * No offer is armed (RF-17): the offer deadline belongs to Specs 009/014, and a
 * direct-ring call has no screening decision to wait for. The ring timeout here is
 * the spec's own 30 seconds, not the offer's 15 or the bridge's 10.
 */

/** RF-8: how long the device rings before the caller goes to the mailbox. */
export const DIRECT_RING_TIMEOUT_MS = 30_000;

export type DirectReceptionOutcome = 'bridged' | 'voicemail' | 'already_active';

/**
 * A single ringing direct call per account (RF-12): a second whitelisted caller
 * arriving while the first is still ringing goes to the mailbox instead of
 * stealing the ringing leg.
 */
@Injectable()
export class DirectReceptionService {
  private readonly logger = new Logger(DirectReceptionService.name);

  private readonly activeCalls = new Set<string>();
  /** Calls that already completed a direct attempt, until they hang up. */
  private readonly settledCalls = new Set<string>();
  private readonly ringingUsers = new Set<number>();

  constructor(
    private readonly deviceSipBridge: DeviceSipBridgeService,
    private readonly comfortAudio: CallComfortAudioService,
    private readonly activeCall: ActiveCallService,
    private readonly voicemail: VoicemailService,
  ) {}

  get ringingCount(): number {
    return this.ringingUsers.size;
  }

  isRinging(callControlId: string): boolean {
    return this.activeCalls.has(callControlId);
  }

  /**
   * Releases the per-call bookkeeping when the call ends.
   *
   * Without this, a redelivered `call.initiated` for the same session would ring
   * the device a second time; with it, the id is forgotten exactly when the call
   * can no longer be rung.
   */
  forget(callControlId: string): void {
    this.activeCalls.delete(callControlId);
    this.settledCalls.delete(callControlId);
  }

  /**
   * Rings the device for a call the filter already allowed.
   *
   * `callId` is the `Call` row the mailbox would attach to, so the failure path
   * needs nothing else.
   */
  async start(
    callControlId: string,
    userId: number,
    callId: number,
  ): Promise<DirectReceptionOutcome> {
    if (this.activeCalls.has(callControlId) || this.settledCalls.has(callControlId)) {
      return 'already_active';
    }

    if (this.ringingUsers.has(userId)) {
      this.logger.warn(
        `A direct call is already ringing for user ${userId}; ${callControlId} goes to the mailbox.`,
      );
      await this.handToVoicemail(callControlId, userId, callId);
      return 'voicemail';
    }

    this.activeCalls.add(callControlId);
    this.ringingUsers.add(userId);

    try {
      const result = await this.deviceSipBridge.bridgeCallerToUserDevice(
        callControlId,
        userId,
        { answerTimeoutMs: DIRECT_RING_TIMEOUT_MS },
      );

      if (result.bridged) {
        // RF-4: the ringback stops the moment the two legs meet, or the first
        // thing the user hears is the tone meant for the caller.
        await this.comfortAudio.stopRingback(callControlId);
        await this.activeCall.markAnswered(callControlId).catch(() => undefined);
        this.logger.log(`Direct call ${callControlId} rang the device and was bridged.`);
        return 'bridged';
      }

      this.logger.warn(
        `Direct call ${callControlId} could not reach the device (${
          result.reason ?? 'unknown'
        }); handing the caller to the mailbox.`,
      );
      await this.handToVoicemail(callControlId, userId, callId);
      return 'voicemail';
    } finally {
      this.activeCalls.delete(callControlId);
      this.settledCalls.add(callControlId);
      this.ringingUsers.delete(userId);
    }
  }

  /**
   * RF-12: unreachable device, failed dial or an unanswered ring.
   *
   * The caller is still connected, so the mailbox takes over rather than hanging
   * up; the greeting replaces the ringback, which `VoicemailService` stops itself.
   */
  private async handToVoicemail(
    callControlId: string,
    userId: number,
    callId: number,
  ): Promise<void> {
    try {
      await this.voicemail.start(callControlId, userId, callId);
    } catch (error) {
      this.logger.error(
        `Mailbox handoff failed for ${callControlId}: ${(error as Error).message}`,
      );
      await this.comfortAudio.stopRingback(callControlId).catch(() => undefined);
      await this.deviceSipBridge.endRingingDeviceLeg(callControlId).catch(() => undefined);
    }
  }
}
