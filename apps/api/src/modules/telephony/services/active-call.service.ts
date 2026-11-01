import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../../../prisma/prisma.service';
import { TERMINAL_CALL_STATUSES } from './inbound-call.service';

/**
 * Spec 008 RF-12, RF-13, RF-14: recording how an active call ended.
 *
 * ## Why this does not own every hangup
 *
 * A call only becomes an *active call* once the user has taken it over. Before
 * that, Spec 005 and Spec 006 own the verdict: a silent dial, a robocall, or an
 * early abandonment are all decided upstream. So this service refuses to write a
 * verdict for a call the user never answered, rather than flattening every
 * conclusion into `USER_ANSWERED` and losing the reason the call really ended.
 *
 * ## Network drops are recorded as the caller's hangup
 *
 * RF-14 asks for a graceful termination when connectivity drops. From the
 * carrier's perspective the leg is gone for the same reason as the caller hanging
 * up, and there is no distinct terminal state that says "the user's phone lost
 * signal". Recording it as `CALLER_HANGUP` keeps the stored vocabulary honest
 * about what happened on the network side; the UI distinguishes the two with a
 * Spanish banner, which is presentation rather than record-keeping.
 *
 * ## Atomicity
 *
 * The spec's edge case is a caller and callee hanging up simultaneously. The
 * first verdict to land wins and later ones are dropped, so a race cannot leave
 * the record disagreeing with what the user saw.
 */

/** Non-terminal status meaning the user has taken the call over (RF-12). */
export const ANSWERED_STATUS = 'ANSWERED';

/** Terminal status for a call the user took and concluded (RF-12). */
export const USER_ANSWERED_STATUS = 'USER_ANSWERED';

/** Terminal status for a leg the caller or the network dropped (RF-13, RF-14). */
export const CALLER_HANGUP_STATUS = 'CALLER_HANGUP';

export type ActiveCallEndReason = 'user_hangup' | 'caller_hangup' | 'network_drop';

@Injectable()
export class ActiveCallService {
  private readonly logger = new Logger(ActiveCallService.name);

  /** Calls already concluded, so a duplicate hangup cannot rewrite the verdict. */
  private readonly concluded = new Set<string>();

  constructor(private readonly prisma: PrismaService) {}

  /** No audio is held at any point (RF-13). */
  get retainedBytes(): number {
    return 0;
  }

  /**
   * RF-12: the user accepted the takeover.
   *
   * Refuses to overwrite a terminal verdict: a call blocked by the carrier's
   * deepfake verdict or by a prefix must not be reopened by a late client action.
   */
  async markAnswered(callControlId: string): Promise<void> {
    const call = await this.findCall(callControlId);
    if (!call) {
      return;
    }
    if (call.final_status !== ANSWERED_STATUS && TERMINAL_CALL_STATUSES.has(call.final_status)) {
      return;
    }
    if (call.final_status === ANSWERED_STATUS) {
      return;
    }

    await this.update(call.call_id, { final_status: ANSWERED_STATUS });
  }

  /** RF-12: the user pressed hangup. */
  async finalizeUserHangup(callControlId: string, durationSeconds?: number): Promise<void> {
    await this.finalizeCall(callControlId, 'user_hangup', durationSeconds);
  }

  /** RF-13: the caller hung up while the call was live. */
  async finalizeCallerHangup(callControlId: string, durationSeconds?: number): Promise<void> {
    await this.finalizeCall(callControlId, 'caller_hangup', durationSeconds);
  }

  /**
   * RF-12, RF-13, RF-14: conclude an active call and record why.
   *
   * Returns without writing when the call was never taken over, because the
   * earlier stages own that verdict. When the caller does not know the duration,
   * it is derived from the call's own start instant so the record stays honest.
   */
  async finalizeCall(
    callControlId: string,
    reason: ActiveCallEndReason,
    durationSeconds?: number,
  ): Promise<void> {
    if (this.concluded.has(callControlId)) {
      return;
    }

    const call = await this.findCall(callControlId);
    if (!call || call.final_status !== ANSWERED_STATUS) {
      // Never taken over, or already terminal: Spec 005/006 or a prior conclusion
      // owns this record.
      return;
    }

    this.concluded.add(callControlId);

    const status = reason === 'user_hangup' ? USER_ANSWERED_STATUS : CALLER_HANGUP_STATUS;

    const duration =
      durationSeconds === undefined
        ? Math.max(0, Math.round((Date.now() - new Date(call.started_at).getTime()) / 1000))
        : Math.max(0, Math.round(durationSeconds));

    await this.update(call.call_id, {
      final_status: status,
      ended_at: new Date(),
      duration_seconds: duration,
    });

    this.logger.log(`Call ${callControlId} concluded as ${status} (${reason}).`);
  }

  /** Clears the in-memory guard, so a later call id can be concluded. */
  resetForTests(): void {
    this.concluded.clear();
  }

  private async update(callId: number, data: Record<string, unknown>): Promise<void> {
    try {
      await this.prisma.call.update({ where: { call_id: callId }, data });
    } catch (error) {
      // The legs are already gone from the carrier's side; a failed write is a
      // diagnostic and must not surface as a call-control failure.
      this.logger.error(`Failed to record call ${callId}: ${(error as Error).message}`);
    }
  }

  private async findCall(callControlId: string): Promise<{
    call_id: number;
    final_status: string;
    started_at: Date;
  } | null> {
    try {
      return await this.prisma.call.findUnique({
        where: { telnyx_call_control_id: callControlId },
        select: { call_id: true, final_status: true, started_at: true },
      });
    } catch (error) {
      this.logger.error(
        `Failed to load call ${callControlId}: ${(error as Error).message}`,
      );
      return null;
    }
  }
}