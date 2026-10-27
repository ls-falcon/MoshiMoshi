import { Injectable, Logger, Optional } from '@nestjs/common';

import { PrismaService } from '../../../prisma/prisma.service';
import type { ScreeningHandoffPort } from '../../audio/services/robocall-detection.ports';
import type { ScreeningHandoff } from '../../audio/services/robocall-detection.ports';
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
import { CallStreamingService } from './call-streaming.service';
import { CallerIdentityService } from '../../identity/identity.service';
import { TakeoverNotificationService } from './takeover-notification.service';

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
 *   - `DeviceSipBridgeService` connects the caller to the user's device by
 *     dialling the user's own WebRTC identity and bridging after the device
 *     answers (RF-5, Spec 014 backend-dialled device leg).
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

/**
 * Spec 009 RF-8, RF-24: how long the caller hears the goodbye audio before the
 * backend ends an unanswered call. Mirrors the generated asset's duration.
 */
export const NO_ANSWER_GRACE_MS = 5_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    // Never hold graceful shutdown open for the goodbye window.
    timer.unref?.();
  });
}

/** The outcome of an Answer or Decline action, for the controller to map. */
export type AnswerActionResult =
  | { outcome: 'answered' }
  | { outcome: 'declined' }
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
    @Optional() private readonly streaming: CallStreamingService | null = null,
    @Optional() private readonly identity: CallerIdentityService | null = null,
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

    // Spec 016: compute identity in parallel with the existing flow, bounded to
    // the 1-second display budget. Persisted when obtained; never blocks screening.
    // Testing bypass: set DISABLE_CALLER_IDENTITY=true to skip the lookup/score.
    const identityDisabled =
      (process.env.DISABLE_CALLER_IDENTITY ?? '').toLowerCase() === 'true';

    const identityPromise =
      identityDisabled || !this.identity
        ? Promise.resolve(null)
        : this.identity.resolve(originNumber).catch(() => null);

    const offer = this.registry.create({
      callControlId: handoff.callControlId,
      userId: handoff.userId,
      originNumber,
      nameMatch: handoff.nameMatch,
    });

    // Attach identity to the offer when it resolves within the budget.
    void identityPromise.then(async (identity) => {
      if (!identity) return;
      offer.callerIdentity = identity;
      const call = await this.findCall(handoff.callControlId);
      if (call) await this.identity?.persist(call.call_id, identity);
    });

    const { signalled, pushed } = await this.notification.notifyTakeoverAvailable({
      callControlId: handoff.callControlId,
      userId: handoff.userId,
      callerNumber: originNumber,
      startedAtMs: new Date(offer.offeredAt).getTime(),
      deadlineAtMs: new Date(offer.deadlineAt).getTime(),
      nameMatch: handoff.nameMatch,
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

    // Spec 018: the assistant and its transcript end when the user takes over.
    await this.callControl.stopTranscription(callControlId).catch(() => undefined);

    // Stop the media stream before bridging so the carrier leg is clean.
    await this.streaming?.endSession(callControlId, 'hangup');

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

  /**
   * RF-8, RF-24: the 15-second window elapsed with no decision.
   *
   * The caller is not dropped into silence: they hear the goodbye asset for a
   * short grace window, then the backend hangs up if they are still connected.
   * The miss is recorded *before* that window so a caller who hangs up while it
   * plays cannot be relabelled COMPLETED by the generic hangup handler. This
   * write deliberately leaves `ended_at` unset: the hangup handler will stamp the
   * true end of the call, five seconds later.
   */
  async handleDeadlineExpired(callControlId: string): Promise<void> {
    const offer = this.registry.get(callControlId);
    if (!offer || offer.state !== 'expired') {
      return;
    }

    await this.comfortAudio.stopRingback(callControlId);

    await this.recordOutcome(callControlId, MISSED_CALL_STATUS, { endCall: false });

    const goodbyePlaying = await this.comfortAudio.playNoAnswerTone(callControlId);
    if (goodbyePlaying) {
      await sleep(NO_ANSWER_GRACE_MS);
    }

    // If the caller already hung up, Telnyx answers 422 and the command is an
    // expected no-op; the call record stays MISSED.
    await this.callControl.hangupCall(callControlId);
    this.logger.log(`Offer for ${callControlId} expired unanswered; call concluded.`);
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
   * webhook. The expiry path needs that because the call outlives the verdict by
   * the goodbye window; every other path ends the call as it records.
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
