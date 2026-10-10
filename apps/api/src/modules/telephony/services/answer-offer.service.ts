import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../../../prisma/prisma.service';
import type { ScreeningHandoffPort } from '../../audio/services/robocall-detection.ports';
import type { ScreeningHandoff } from '../../audio/services/robocall-detection.ports';
import { ActiveCallService, CALLER_HANGUP_STATUS } from './active-call.service';
import { CallComfortAudioService } from './call-comfort-audio.service';
import {
  ANSWER_OFFER_EXPIRED_EVENT,
  AnswerOfferRegistry,
} from './answer-offer.registry';
import { TERMINAL_CALL_STATUSES } from './inbound-call.service';
import { TelnyxCallControlService } from './telnyx-call-control.service';
import { TakeoverNotificationService } from './takeover-notification.service';
import { VoiceBridgeService } from './voice-bridge.service';
import type { BridgeFailureReason } from './voice-bridge.service';

/**
 * Spec 009 RF-2 through RF-16, RF-27: the human-in-the-loop answer path.
 *
 * This service is the join between three things that already existed and one
 * that is new:
 *
 *   - Spec 006 classifies the caller as human and hands the call here through
 *     `ScreeningHandoffPort`. Only that verdict reaches this method, so a
 *     robocall or a silent dial never produces an offer (RF-3, RF-4).
 *   - `TakeoverNotificationService` delivers the offer over the realtime socket
 *     and the FCM push, and reports whether either reached the user (RF-2).
 *   - `VoiceBridgeService.bridgeCallToUser` connects the caller to the user's
 *     WebRTC leg when the user accepts (RF-5).
 *
 * The new part is the lifecycle in `AnswerOfferRegistry`: offered for 15 seconds,
 * then answered, declined, expired or withdrawn exactly once. Every exit path
 * stops the hold tone and records an outcome, and no path may overwrite a
 * verdict the acoustic stage already wrote (RF-7, RF-14).
 *
 * ## Why the exit actions live here and not in the registry
 *
 * The registry is a pure state machine with no carrier client, so it can be
 * tested with fake timers alone. The carrier and database side effects of leaving
 * the offered state belong to whoever owns the call, which is this service.
 */

/** Spec 009 Task 10: a call the user never accepted. */
export const MISSED_CALL_STATUS = 'MISSED';

/** The outcome of an Answer or Decline action, for the controller to map. */
export type AnswerActionResult =
  | { outcome: 'answered' }
  | { outcome: 'declined' }
  | { outcome: 'already_final' }
  | { outcome: 'not_found' }
  | { outcome: 'bridge_failed'; reason?: BridgeFailureReason };

@Injectable()
export class AnswerOfferService implements ScreeningHandoffPort {
  private readonly logger = new Logger(AnswerOfferService.name);

  constructor(
    private readonly registry: AnswerOfferRegistry,
    private readonly notification: TakeoverNotificationService,
    private readonly comfortAudio: CallComfortAudioService,
    private readonly voiceBridge: VoiceBridgeService,
    private readonly activeCall: ActiveCallService,
    private readonly callControl: TelnyxCallControlService,
    private readonly prisma: PrismaService,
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
    const offer = this.registry.create({
      callControlId: handoff.callControlId,
      userId: handoff.userId,
      originNumber,
    });

    const { signalled, pushed } = await this.notification.notifyTakeoverAvailable({
      callControlId: handoff.callControlId,
      userId: handoff.userId,
      callerNumber: originNumber,
      startedAtMs: new Date(offer.offeredAt).getTime(),
      deadlineAtMs: new Date(offer.deadlineAt).getTime(),
    });

    // RF-9, RF-16: neither channel reached the user, so the call cannot be
    // offered. Conclude it now rather than holding the caller for 15 seconds.
    if (!signalled && !pushed) {
      await this.withdrawUndelivered(handoff.callControlId);
      return;
    }

    this.logger.log(
      `Offered ${handoff.callControlId} to user ${handoff.userId} until ${offer.deadlineAt}.`,
    );
  }

  /**
   * RF-5, RF-7, RF-11, RF-14, RF-22: the user accepted.
   *
   * The offer is claimed first, so a second Answer is refused before the tone is
   * stopped or the bridge is attempted. `answered` is written only after the
   * carrier confirms the bridge.
   */
  async answer(
    callControlId: string,
    userId: number,
    userLegId: string,
    ephemeralToken: string,
  ): Promise<AnswerActionResult> {
    const ownership = this.claimOfferFor(callControlId, userId);
    if (ownership) {
      return ownership;
    }

    // RF-7, RF-28: the caller must stop hearing the hold tone before the two
    // legs are connected, or the first thing the user hears is the ringback.
    await this.comfortAudio.stopRingback(callControlId);

    const bridged = await this.voiceBridge.bridgeCallToUser(
      callControlId,
      userLegId,
      ephemeralToken,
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
    await this.callControl.hangupCall(callControlId);
    await this.recordOutcome(callControlId, MISSED_CALL_STATUS);
    this.logger.log(`User declined ${callControlId}.`);
    return { outcome: 'declined' };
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
    if (this.registry.settle(callControlId, 'withdrawn') !== 'settled') {
      return false;
    }

    await this.comfortAudio.stopRingback(callControlId);
    await this.recordOutcome(callControlId, CALLER_HANGUP_STATUS);
    this.logger.log(`Caller hung up during the offer for ${callControlId}.`);
    return true;
  }

  /** RF-8, RF-24: the 15-second window elapsed with no decision. */
  async handleDeadlineExpired(callControlId: string): Promise<void> {
    const offer = this.registry.get(callControlId);
    if (!offer || offer.state !== 'expired') {
      return;
    }

    await this.comfortAudio.stopRingback(callControlId);
    await this.callControl.hangupCall(callControlId);
    await this.recordOutcome(callControlId, MISSED_CALL_STATUS);
    this.logger.log(`Offer for ${callControlId} expired unanswered.`);
  }

  /** RF-9, RF-16: the offer could not be delivered, so the call is concluded. */
  private async withdrawUndelivered(callControlId: string): Promise<void> {
    if (this.registry.settle(callControlId, 'withdrawn') !== 'settled') {
      return;
    }

    await this.comfortAudio.stopRingback(callControlId);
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
   */
  private async recordOutcome(callControlId: string, status: string): Promise<void> {
    const call = await this.findCall(callControlId);
    if (!call || TERMINAL_CALL_STATUSES.has(call.final_status)) {
      return;
    }

    const endedAt = new Date();
    const durationSeconds = Math.max(
      0,
      Math.round((endedAt.getTime() - new Date(call.started_at).getTime()) / 1000),
    );

    try {
      await this.prisma.call.update({
        where: { call_id: call.call_id },
        data: { final_status: status, ended_at: endedAt, duration_seconds: durationSeconds },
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
