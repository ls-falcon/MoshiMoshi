import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DirectRingPushPayload } from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';
import { ActiveCallService } from './active-call.service';
import { CallComfortAudioService } from './call-comfort-audio.service';
import { DeviceSipBridgeService } from './device-sip-bridge.service';
import { TERMINAL_CALL_STATUSES } from './inbound-call.service';
import { VoicemailService } from './voicemail.service';

/** The caller behind a ringing device leg, as the device needs to show it. */
export interface RingingDirectCall {
  /** The caller's leg: the id the device reports back on decline. */
  callerCallControlId: string;
  callerNumber: string;
  startedAt: string;
}

/**
 * Spec 017 RF-2: wakes the app so it registers before the direct-ring dial.
 *
 * A SIP leg can only reach a registered endpoint, and the app is not registered
 * while it is idle, so the announcement is not optional — it is what makes the
 * dial land at all.
 */
export interface DirectRingPushPort {
  dispatchDirectRing(userId: number, payload: DirectRingPushPayload): Promise<boolean>;
}

export const DIRECT_RING_PUSH_PORT = Symbol('DIRECT_RING_PUSH_PORT');

/**
 * How long the cloud waits between the wake-up push and the dial.
 *
 * Long enough for a cold app to fetch a credential and complete the WebSocket
 * handshake, short enough that the caller does not notice: they are already
 * hearing ringback. Configuration rather than a constant, because a slow device
 * with a cold JS runtime is an operational reality, not a bug.
 */
export const DIRECT_RING_REGISTER_DELAY_ENV = 'DIRECT_RING_REGISTER_DELAY_MS';
export const DEFAULT_REGISTER_DELAY_MS = 1_500;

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

export type DirectReceptionOutcome = 'bridged' | 'voicemail' | 'already_active' | 'caller_hangup';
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
    private readonly prisma: PrismaService,
    @Inject(DIRECT_RING_PUSH_PORT) private readonly push: DirectRingPushPort,
    private readonly config: ConfigService,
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
      await this.recordDirectOutcome(callId, 'MISSED');
      await this.handToVoicemail(callControlId, userId, callId);
      return 'voicemail';
    }

    this.activeCalls.add(callControlId);
    this.ringingUsers.add(userId);

    try {
      // Spec 017 RF-2: announce the call before dialling. The device cannot receive
      // the leg while it is idle, so the push is what makes the dial land; a push
      // failure is not fatal, it just means this call will end in the mailbox.
      await this.announce(callControlId, userId, callId);
      await this.waitForRegistration();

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
        await this.recordDirectOutcome(callId, 'ANSWERED');
        this.logger.log(`Direct call ${callControlId} rang the device and was bridged.`);
        return 'bridged';
      }

      if (result.reason === 'caller_hangup') {
        // The caller gave up while the phone was ringing: there is nobody left to
        // hand over, and the call is a miss rather than a completed conversation.
        this.logger.log(
          `Direct call ${callControlId}: the caller hung up while the device was ringing.`,
        );
        await this.recordDirectOutcome(callId, 'MISSED', { markMissed: true });
        return 'caller_hangup';
      }

      this.logger.warn(
        `Direct call ${callControlId} could not reach the device (${
          result.reason ?? 'unknown'
        }); handing the caller to the mailbox.`,
      );
      await this.recordDirectOutcome(callId, 'MISSED');
      const handedOver = await this.handToVoicemail(callControlId, userId, callId);
      return handedOver ? 'voicemail' : 'caller_hangup';
    } finally {
      this.activeCalls.delete(callControlId);
      this.settledCalls.add(callControlId);
      this.ringingUsers.delete(userId);
    }
  }

  /**
   * Spec 017 RF-2, RF-18: what the device must show for a leg it is being rung
   * on.
   *
   * The invite only carries the device leg id, and its remote number is the user's
   * own virtual number — not the caller's. The original number therefore has to
   * come from the backend, scoped to the owner, or the native screen would show
   * the user their own DID.
   */
  async ringingCall(
    deviceLegId: string,
    userId: number,
  ): Promise<RingingDirectCall | null> {
    const ringing = this.deviceSipBridge.findRingingCall(deviceLegId);
    if (ringing === null) {
      return null;
    }

    try {
      const call = await this.prisma.call.findFirst({
        where: {
          telnyx_call_control_id: ringing.callerLegId,
          user_id: userId,
        },
        select: { origin_number: true, started_at: true },
      });
      if (!call) {
        return null;
      }
      return {
        callerCallControlId: ringing.callerLegId,
        callerNumber: call.origin_number,
        startedAt: call.started_at.toISOString(),
      };
    } catch (error) {
      this.logger.error(
        `Ringing-call lookup failed for leg ${deviceLegId}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /**
   * Spec 017 RF-7: the user declined a call that was ringing directly.
   *
   * There is no offer to settle here, so this is the mirror of `start`'s failure
   * path: stop the ringing leg, keep the caller, and let the mailbox take over.
   * A call that is not the caller's own is reported as not found, never forbidden,
   * so the response cannot confirm that another account's call exists.
   */
  async declineRinging(
    callerCallControlId: string,
    userId: number,
  ): Promise<'voicemail' | 'not_found'> {
    try {
      const call = await this.prisma.call.findFirst({
        where: { telnyx_call_control_id: callerCallControlId, user_id: userId },
        select: { call_id: true },
      });
      if (!call) {
        return 'not_found';
      }

      await this.deviceSipBridge.endRingingDeviceLeg(callerCallControlId);
      this.forget(callerCallControlId);
      await this.recordDirectOutcome(call.call_id, 'DECLINED');
      await this.handToVoicemail(callerCallControlId, userId, call.call_id);
      this.logger.log(`User declined direct call ${callerCallControlId}; caller in the mailbox.`);
      return 'voicemail';
    } catch (error) {
      this.logger.error(
        `Direct decline failed for ${callerCallControlId}: ${(error as Error).message}`,
      );
      return 'not_found';
    }
  }

  /**
   * Spec 017 RF-2: tell the device a call is about to ring it.
   *
   * The payload carries the caller's number because the SIP invite cannot: its
   * remote number is the user's own virtual number.
   */
  private async announce(callControlId: string, userId: number, callId: number): Promise<void> {
    try {
      const call = await this.prisma.call.findUnique({
        where: { call_id: callId },
        select: { origin_number: true, started_at: true },
      });
      if (!call) {
        return;
      }

      const payload: DirectRingPushPayload = {
        type: 'direct_call_ringing',
        callControlId,
        callerNumber: call.origin_number,
        startedAtMs: call.started_at.getTime(),
      };
      const announced = await this.push.dispatchDirectRing(userId, payload);
      if (!announced) {
        this.logger.warn(
          `Direct call ${callControlId}: the device was not reachable to announce it; dialling anyway.`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Direct call ${callControlId}: announcement failed (${(error as Error).message}); dialling anyway.`,
      );
    }
  }

  /** Waits the configured window for the app to finish registering. */
  private async waitForRegistration(): Promise<void> {
    const configured = Number(this.config.get<string>(DIRECT_RING_REGISTER_DELAY_ENV));
    const delay = Number.isFinite(configured) && configured >= 0
      ? configured
      : DEFAULT_REGISTER_DELAY_MS;
    if (delay === 0) {
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, delay);
      timer.unref?.();
    });
  }

  /**
   * Spec 017 RF-5: the device accepted a call that was ringing directly.
   *
   * There is no offer to settle, and the bridge is already under way — answering
   * the invite produces the `call.answered` the bridge waits for. This only
   * confirms ownership, so the accept the user already made is not answered with a
   * 404.
   *
   * It deliberately does **not** mark the call answered: tapping Answer is consent,
   * not a conversation. `start` records ANSWERED once the carrier confirms the two
   * legs are joined, so a call whose media never came up cannot be stored as one
   * the user spoke on.
   */
  async acceptRinging(callerCallControlId: string, userId: number): Promise<boolean> {
    try {
      const call = await this.prisma.call.findFirst({
        where: { telnyx_call_control_id: callerCallControlId, user_id: userId },
        select: { call_id: true },
      });
      return call !== null;
    } catch (error) {
      this.logger.error(
        `Direct accept failed for ${callerCallControlId}: ${(error as Error).message}`,
      );
      return false;
    }
  }

  /**
   * Spec 017 RF-16: records how the direct-ring call ended, beside its status.
   *
   * `markMissed` is for the paths where no mailbox follows (the caller gave up
   * while the phone rang): the call never happened, so it must not stay in a
   * status that claims it completed.
   */
  private async recordDirectOutcome(
    callId: number,
    outcome: 'ANSWERED' | 'DECLINED' | 'MISSED',
    options: { markMissed?: boolean } = {},
  ): Promise<void> {
    try {
      if (options.markMissed === true) {
        await this.prisma.call.updateMany({
          where: { call_id: callId, final_status: { notIn: [...TERMINAL_CALL_STATUSES] } },
          data: { direct_outcome: outcome, final_status: 'MISSED', ended_at: new Date() },
        });
        return;
      }

      await this.prisma.call.update({
        where: { call_id: callId },
        data: { direct_outcome: outcome },
      });
    } catch (error) {
      this.logger.warn(
        `Could not record direct outcome for call ${callId}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * RF-12: unreachable device, failed dial or an unanswered ring.
   *
   * The caller is still connected, so the mailbox takes over rather than hanging
   * up; the greeting replaces the ringback, which `VoicemailService` stops itself.
   *
   * A caller who already hung up is not handed anywhere: starting a mailbox on a
   * dead leg used to leave a message row and a push for audio that never existed.
   */
  private async handToVoicemail(
    callControlId: string,
    userId: number,
    callId: number,
  ): Promise<boolean> {
    try {
      if (!(await this.callerStillConnected(callId))) {
        this.logger.warn(
          `Direct call ${callControlId}: the caller is already gone; no mailbox handoff.`,
        );
        return false;
      }
      await this.voicemail.start(callControlId, userId, callId);
      return true;
    } catch (error) {
      this.logger.error(
        `Mailbox handoff failed for ${callControlId}: ${(error as Error).message}`,
      );
      await this.comfortAudio.stopRingback(callControlId).catch(() => undefined);
      await this.deviceSipBridge.endRingingDeviceLeg(callControlId).catch(() => undefined);
      return false;
    }
  }

  /** True while the stored row still describes a caller on the line. */
  private async callerStillConnected(callId: number): Promise<boolean> {
    try {
      const call = await this.prisma.call.findUnique({
        where: { call_id: callId },
        select: { ended_at: true, final_status: true },
      });
      if (call === null) {
        return false;
      }
      return call.ended_at === null && !TERMINAL_CALL_STATUSES.has(call.final_status);
    } catch {
      // Fail open: the mailbox is the safer fallback for a lookup that fails.
      return true;
    }
  }
}
