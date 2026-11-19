import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { AnswerOffer } from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';
import { ActiveCallService, CALLER_HANGUP_STATUS } from './active-call.service';
import { CallComfortAudioService } from './call-comfort-audio.service';
import {
  ANSWER_OFFER_EXPIRED_EVENT,
  AnswerOfferRegistry,
} from './answer-offer.registry';
import { DeviceSipBridgeService } from './device-sip-bridge.service';
import type { DeviceBridgeFailureReason } from './device-sip-bridge.service';
import { TERMINAL_CALL_STATUSES } from './inbound-call.service';
import { TelnyxCallControlService } from './telnyx-call-control.service';
import { CallerIdentityService } from '../../identity/identity.service';
import { TakeoverNotificationService } from './takeover-notification.service';
import { VoicemailService } from './voicemail.service';

/**
 * Spec 018: what the assistant hands over when it decides the user should be
 * offered the call.
 *
 * Specs 005/006 removed the acoustic pipeline that used to produce this, so the
 * reason is now the assistant's own trigger rather than a classification verdict,
 * and no audio frames travel with it.
 */
export interface ScreeningHandoff {
  callControlId: string;
  userId: number;
  /** Why the offer was raised, for logs and the history. */
  reason: 'assistant_completed';
  /** Spec 018: the assistant's advisory name comparison, forwarded to the offer. */
  nameMatch?: 'MATCH' | 'MISMATCH' | 'UNKNOWN';
}

/** The port the assistant uses to hand a screened call to the human. */
export interface ScreeningHandoffPort {
  beginScreening(handoff: ScreeningHandoff): Promise<void>;
}

/**
 * Spec 009 RF-2 through RF-16, RF-27: the human-in-the-loop answer path.
 *
 * This service is the join between three things that already existed and one
 * that is new:
 *
 *   - The assistant completes its screening and hands the call here through
 *     `ScreeningHandoffPort`. A robocall blocked by the carrier's deepfake
 *     verdict or a caller dropped for silence never reaches this method (RF-3,
 *     RF-4).
 *   - `TakeoverNotificationService` delivers the offer over the realtime socket
 *     and the FCM push, and reports whether either reached the user (RF-2).
 *   - `DeviceSipBridgeService` connects the caller to the user's device by
 *     dialling the user's own WebRTC identity and bridging after the device
 *     answers (RF-5, Spec 014 backend-dialled device leg).
 *
 * The new part is the lifecycle in `AnswerOfferRegistry`: offered for 20 seconds,
 * then answered, declined, expired or withdrawn exactly once. Every exit path
 * stops the hold tone and records an outcome, and no path may overwrite an
 * earlier terminal verdict (RF-7, RF-14).
 *
 * ## Why the exit actions live here and not in the registry
 *
 * The registry is a pure state machine with no carrier client, so it can be
 * tested with fake timers alone. The carrier and database side effects of leaving
 * the offered state belong to whoever owns the call, which is this service.
 */

/** Spec 009 Task 10: a call the user never accepted. */
export const MISSED_CALL_STATUS = 'MISSED';

/** Spec 019: the user sent the screened call to the mailbox. */
export const FORWARDED_VOICEMAIL_STATUS = 'FORWARDED_VOICEMAIL';

/** Spec 009 RF-21: the device could not connect, so the call was not established. */
export const REJECTED_CALL_STATUS = 'REJECTED';

/** How long the caller hears the apology before the leg is released. */
export const APOLOGY_WINDOW_MS = 4_000;

/** Spoken when the device media path fails after the backend bridged (RF-21). */
export const CONNECT_FAILED_APOLOGY =
  'No pudimos conectar la llamada. Por favor, intenta de nuevo más tarde.';

/**
 * Spec 009 RF-31: spoken to the caller while the device leg is being established.
 *
 * Short on purpose. The bridge cuts it when the two legs join, and waiting for
 * playback to finish would add back the seconds it exists to cover.
 */
export const CONNECT_WAIT_TEXT = 'Gracias. Por favor espera.';

/** The outcome of an Answer, Decline or Voicemail action, for the controller to map. */
export type AnswerActionResult =
  | { outcome: 'answered' }
  | { outcome: 'declined' }
  | { outcome: 'voicemail' }
  | { outcome: 'already_final' }
  | { outcome: 'not_found' }
  | { outcome: 'bridge_failed'; reason?: DeviceBridgeFailureReason };

@Injectable()
export class AnswerOfferService implements ScreeningHandoffPort {
  private readonly logger = new Logger(AnswerOfferService.name);

  constructor(
    private readonly registry: AnswerOfferRegistry,
    private readonly notification: TakeoverNotificationService,
    private readonly comfortAudio: CallComfortAudioService,
    private readonly deviceSipBridge: DeviceSipBridgeService,
    private readonly activeCall: ActiveCallService,
    private readonly callControl: TelnyxCallControlService,
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(CallerIdentityService)
    private readonly identity: CallerIdentityService | null = null,
    @Optional()
    @Inject(VoicemailService)
    private readonly voicemail: VoicemailService | null = null,
  ) {
    this.registry.on(ANSWER_OFFER_EXPIRED_EVENT, (offer: { callControlId: string }) => {
      void this.handleDeadlineExpired(offer.callControlId);
    });
  }

  /**
   * RF-2, RF-3, RF-4, RF-13: the human verdict arrived.
   *
   * Idempotent per call: a repeated verdict or a redelivered webhook must not
   * restart the window or dispatch a second offer.
   */
  async beginScreening(handoff: ScreeningHandoff): Promise<void> {
    if (this.registry.has(handoff.callControlId)) {
      return;
    }

    const originNumber = await this.originNumberFor(handoff.callControlId);

    // Spec 016: the identity travels with the offer so the first frame the
    // device receives already carries it (RF-7). The lookup has its own timeout
    // (800 ms, below the one-second budget); a failure or timeout resolves null
    // and the offer is sent without identity rather than delayed further (RF-9).
    const identity = this.identity
      ? await this.identity.resolve(originNumber).catch(() => null)
      : null;

    const offer = this.registry.create({
      callControlId: handoff.callControlId,
      userId: handoff.userId,
      originNumber,
      nameMatch: handoff.nameMatch,
      ...(identity ? { callerIdentity: identity } : {}),
    });

    if (identity) {
      const call = await this.findCall(handoff.callControlId);
      if (call) await this.identity?.persist(call.call_id, identity);
    }

    const { signalled, pushed } = await this.notification.notifyTakeoverAvailable({
      callControlId: handoff.callControlId,
      userId: handoff.userId,
      callerNumber: originNumber,
      startedAtMs: new Date(offer.offeredAt).getTime(),
      deadlineAtMs: new Date(offer.deadlineAt).getTime(),
      nameMatch: handoff.nameMatch,
      ...(identity ? { callerIdentity: identity } : {}),
    });

    // RF-9, RF-16: neither channel reached the user, so the call cannot be
    // offered. Conclude it now rather than holding the caller for 20 seconds.
    if (!signalled && !pushed) {
      await this.withdrawUndelivered(handoff.callControlId);
      return;
    }

    this.logger.log(
      `Offered ${handoff.callControlId} to user ${handoff.userId} until ${offer.deadlineAt}.`,
    );
  }

  /**
   * Spec 009 RF-8, RF-24 / Spec 018: the assistant spent part of the window on the
   * reason prompt. Restart it and return the new instant so the device can re-arm
   * its dismissal timer. Null when the offer is no longer open.
   */
  /**
   * Spec 021: whether this call still has a live offer.
   *
   * The assistant consults it before accepting a fragment: once the mailbox owns
   * the call, the screening transcript must stop growing, and the expiry path has
   * no direct signal to the assistant.
   */
  hasOpenOffer(callControlId: string): boolean {
    return this.registry.get(callControlId) !== null;
  }

  /** Spec 009 RF-8: the offer currently waiting for this user, or null. */
  openOfferFor(userId: number): AnswerOffer | null {
    return this.registry.openOfferFor(userId);
  }

  extendOffer(callControlId: string): Date | null {
    const offer = this.registry.extend(callControlId);
    return offer ? new Date(offer.deadlineAt) : null;
  }

  /**
   * RF-5, RF-7, RF-11, RF-14, RF-22: the user accepted.
   *
   * The offer is claimed first, so a second Answer is refused before the tone is
   * stopped or the bridge is attempted. `answered` is written only after the
   * carrier confirms the bridge.
   *
   * Spec 014 (backend-dialled device leg): the device did not and does not
   * report a leg id. The bridge places the device's leg from here, hears its
   * `call.answered` webhook, and then connects the two existing legs.
   */
  async answer(callControlId: string, userId: number): Promise<AnswerActionResult> {
    const ownership = this.claimOfferFor(callControlId, userId);
    if (ownership) {
      return ownership;
    }

    // RF-7, RF-28: the caller must stop hearing the hold tone before the two
    // legs are connected, or the first thing the user hears is the ringback.
    await this.comfortAudio.stopRingback(callControlId);

    // Spec 009 RF-31: dialling the device and joining the legs takes seconds.
    // The phrase starts before that work so the caller is not left in silence,
    // and it interrupts the assistant if the reason question is still playing.
    // Only the carrier's acceptance is awaited: the bridge cuts the playback
    // when the legs join, and a failed synthesis must not fail the answer.
    await this.callControl
      .speak(callControlId, CONNECT_WAIT_TEXT, {
        stopCurrent: true,
        clientState: { k: 'wait' },
      })
      .catch(() => false);

    // Spec 018: the assistant and its transcript end when the user takes over.
    await this.callControl.stopTranscription(callControlId).catch(() => undefined);

    const bridged = await this.deviceSipBridge.bridgeCallerToUserDevice(
      callControlId,
      userId,
    );
    if (!bridged.bridged) {
      this.registry.settle(callControlId, 'withdrawn');
      this.logger.warn(
        `Bridge for ${callControlId} failed (${bridged.reason ?? 'unknown'}); withdrew the offer.`,
      );
      return { outcome: 'bridge_failed', reason: bridged.reason };
    }

    this.registry.settle(callControlId, 'answered');
    await this.activeCall.markAnswered(callControlId);
    this.logger.log(`User answered ${callControlId}.`);
    return { outcome: 'answered' };
  }

  /** RF-6, RF-7: the user declined. */
  async decline(callControlId: string, userId: number): Promise<AnswerActionResult> {
    const ownership = this.claimOfferFor(callControlId, userId, 'declined');
    if (ownership) {
      return ownership;
    }

    await this.comfortAudio.stopRingback(callControlId);
    await this.callControl.stopTranscription(callControlId).catch(() => undefined);
    await this.callControl.hangupCall(callControlId);
    await this.recordOutcome(callControlId, MISSED_CALL_STATUS);
    this.logger.log(`User declined ${callControlId}.`);
    return { outcome: 'declined' };
  }

  /** Spec 019 RF-3: send the screened caller to the mailbox. */
  async sendToVoicemail(
    callControlId: string,
    userId: number,
  ): Promise<AnswerActionResult> {
    // `declined` is the registry's word for "resolved without answering". The
    // destination of the call is the `Call.final_status`, not an offer state, so
    // the shared lifecycle (Spec 009 RF-10) is left with its two outcomes.
    const ownership = this.claimOfferFor(callControlId, userId, 'declined');
    if (ownership) {
      return ownership;
    }

    await this.comfortAudio.stopRingback(callControlId);
    await this.callControl.stopTranscription(callControlId).catch(() => undefined);

    const call = await this.findCall(callControlId);
    if (!call) {
      // The offer was settled but there is no row to attach a mailbox to. Hanging
      // up is the only outcome that does not leave the caller listening to
      // nothing, and the response still reports the call as unknown.
      await this.callControl.hangupCall(callControlId);
      return { outcome: 'not_found' };
    }

    await this.recordOutcome(callControlId, FORWARDED_VOICEMAIL_STATUS, { endCall: false });
    await this.voicemail?.start(callControlId, userId, call.call_id);
    this.logger.log(`User sent ${callControlId} to voicemail.`);
    return { outcome: 'voicemail' };
  }

  /**
   * RF-12: the caller hung up while the offer was still open. Withdraw now rather
   * than waiting for the deadline, and never relabel a call the user already
   * answered.
   *
   * @returns true when an open offer was withdrawn.
   */
  async handleCallerHangup(callControlId: string): Promise<boolean> {
    const offer = this.registry.get(callControlId);
    if (!offer) {
      return false;
    }

    // Spec 008 RF-13: once the user has answered, the caller dropping is the end
    // of a live call, not a withdrawn offer. `finalizeCallerHangup` only writes
    // on an ANSWERED row, so it cannot relabel an earlier verdict.
    if (offer.state === 'answered') {
      await this.activeCall.finalizeCallerHangup(callControlId);
      return true;
    }

    if (this.registry.settle(callControlId, 'withdrawn') !== 'settled') {
      return false;
    }

    await this.notification.withdrawOffer(offer.userId, callControlId);
    await this.comfortAudio.stopRingback(callControlId);
    await this.recordOutcome(callControlId, CALLER_HANGUP_STATUS);
    this.logger.log(`Caller hung up during the offer for ${callControlId}.`);
    return true;
  }

  /**
   * Spec 009 RF-21 / Spec 014 RF-10: the device answered, the backend bridged, and
   * then the device media path failed. The caller is still connected to nobody, so
   * this speaks an apology and releases the leg instead of leaving a dead call.
   *
   * The apology is not awaited to completion: `speak` returns when the command is
   * accepted, so the hangup is scheduled after the phrase has had time to play.
   */
  async connectFailed(
    callControlId: string,
    userId: number,
  ): Promise<{ outcome: 'failed' | 'not_found' | 'already_final' }> {
    const offer = this.registry.get(callControlId);
    if (!offer || offer.userId !== userId) {
      return { outcome: 'not_found' };
    }
    if (offer.state !== 'answered' && offer.state !== 'answering') {
      return { outcome: 'already_final' };
    }

    await this.callControl
      .speak(callControlId, CONNECT_FAILED_APOLOGY, {
        // Spec 021 (diagnostic): its own token, so the event is not read as a
        // screening prompt finishing.
        clientState: { k: 'apology' },
      })
      .catch(() => false);
    await this.recordOutcome(callControlId, REJECTED_CALL_STATUS);

    const timer = setTimeout(() => {
      void this.callControl.hangupCall(callControlId).catch(() => undefined);
    }, APOLOGY_WINDOW_MS);
    timer.unref?.();

    this.logger.warn(`Device media failed for ${callControlId}; apologised and released the caller.`);
    return { outcome: 'failed' };
  }

  /**
   * RF-8, RF-24, Spec 019 RF-4: the 20-second window elapsed with no decision.
   *
   * The caller is not dropped into silence and not hung up: the call is handed to
   * the mailbox, which plays the greeting, records and transcribes. The verdict is
   * written *before* the handoff so a caller who hangs up during the greeting
   * cannot be relabelled COMPLETED by the generic hangup handler. This write
   * deliberately leaves `ended_at` unset: the call is still live.
   */
  async handleDeadlineExpired(callControlId: string): Promise<void> {
    const offer = this.registry.get(callControlId);
    if (!offer || offer.state !== 'expired') {
      return;
    }

    await this.comfortAudio.stopRingback(callControlId);
    // Spec 014 RF-8: the device may still be showing the offer on screen.
    await this.notification.withdrawOffer(offer.userId, callControlId, 'expired');

    // Spec 019 RF-4: an unanswered screening offer goes to voicemail, not to a
    // silent hangup. The mailbox starts the tone, recording and transcription.
    const call = await this.findCall(callControlId);
    if (call) {
      await this.recordOutcome(callControlId, FORWARDED_VOICEMAIL_STATUS, { endCall: false });
      // The assistant's transcription is still running at this point. Stopping it
      // before the mailbox starts is what lets the mailbox open its own stream;
      // Telnyx rejects a second `transcription_start` on the same call (HTTP 422).
      await this.callControl.stopTranscription(callControlId).catch(() => undefined);
      await this.voicemail?.start(callControlId, offer.userId, call.call_id);
      this.logger.log(`Offer for ${callControlId} expired; caller handed to voicemail.`);
      return;
    }

    await this.callControl.hangupCall(callControlId);
    this.logger.log(`Offer for ${callControlId} expired unanswered; call concluded.`);
  }

  /**
   * Spec 021 RF-7: a terminal phrase already handed the caller to the mailbox.
   * The offer must not stay answerable, or the user could bridge into a mailbox
   * recording that already owns the call.
   */
  async withdrawForMailbox(callControlId: string): Promise<void> {
    const offer = this.registry.get(callControlId);
    if (!offer) {
      return;
    }
    if (this.registry.settle(callControlId, 'declined') !== 'settled') {
      return;
    }
    await this.notification.withdrawOffer(offer.userId, callControlId, 'mailbox');
  }

  /** RF-9, RF-16: the offer could not be delivered, so the call is concluded. */
  private async withdrawUndelivered(callControlId: string): Promise<void> {
    if (this.registry.settle(callControlId, 'withdrawn') !== 'settled') {
      return;
    }

    await this.comfortAudio.stopRingback(callControlId);
    await this.callControl.stopTranscription(callControlId).catch(() => undefined);
    await this.callControl.hangupCall(callControlId);
    await this.recordOutcome(callControlId, MISSED_CALL_STATUS);
    this.logger.warn(
      `Offer for ${callControlId} was undeliverable; call concluded as ${MISSED_CALL_STATUS}.`,
    );
  }

  /**
   * RF-27: resolve the offer and refuse it unless the verified token subject owns
   * it. A call that belongs to another user is reported as `not_found`, never
   * `forbidden`, so the response does not disclose that the call exists.
   */
  private claimOfferFor(
    callControlId: string,
    userId: number,
    next: 'answering' | 'declined' = 'answering',
  ): AnswerActionResult | null {
    const offer = this.registry.get(callControlId);
    if (!offer || offer.userId !== userId) {
      return { outcome: 'not_found' };
    }

    const settled = this.registry.settle(callControlId, next);
    if (settled !== 'settled') {
      return { outcome: 'already_final' };
    }
    return null;
  }

  /**
   * RF-14, RF-17: write the offer outcome, unless a deliberate verdict already
   * exists. An acoustic block is never rewritten by a late decline or timeout.
   *
   * `endCall: false` records only the verdict, leaving the timing to the hangup
   * webhook. Spec 019 uses it for the mailbox handoff, where the call keeps
   * running while the caller leaves a message; every other path ends the call as
   * it records.
   */
  private async recordOutcome(
    callControlId: string,
    status: string,
    options: { endCall?: boolean } = {},
  ): Promise<void> {
    const call = await this.findCall(callControlId);
    if (!call || TERMINAL_CALL_STATUSES.has(call.final_status)) {
      return;
    }

    const data: { final_status: string; ended_at?: Date; duration_seconds?: number } = {
      final_status: status,
    };

    if (options.endCall !== false) {
      const endedAt = new Date();
      data.ended_at = endedAt;
      data.duration_seconds = Math.max(
        0,
        Math.round((endedAt.getTime() - new Date(call.started_at).getTime()) / 1000),
      );
    }

    try {
      await this.prisma.call.update({
        where: { call_id: call.call_id },
        data,
      });
    } catch (error) {
      this.logger.error(
        `Failed to record ${status} for ${callControlId}: ${(error as Error).message}`,
      );
    }
  }

  private async originNumberFor(callControlId: string): Promise<string> {
    const call = await this.findRecord(callControlId);
    return call?.origin_number ?? '';
  }

  private async findRecord(callControlId: string): Promise<{
    call_id: number;
    origin_number: string;
    final_status: string;
    started_at: Date;
  } | null> {
    try {
      return await this.prisma.call.findUnique({
        where: { telnyx_call_control_id: callControlId },
        select: {
          call_id: true,
          origin_number: true,
          final_status: true,
          started_at: true,
        },
      });
    } catch (error) {
      this.logger.error(
        `Failed to load call ${callControlId}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  private async findCall(callControlId: string) {
    return this.findRecord(callControlId);
  }
}
