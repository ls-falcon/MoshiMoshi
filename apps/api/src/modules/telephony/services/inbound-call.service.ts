import { Injectable, Logger } from '@nestjs/common';
import type { Call } from '@prisma/client';

import { PrismaService } from '../../../prisma/prisma.service';
import { ANONYMOUS_ORIGIN } from './call-event-parser.service';
import type { ParsedCallEvent } from './call-event-parser.service';
import { TelnyxCallControlService } from './telnyx-call-control.service';

/** The status every freshly ingested call starts in (Spec 004 RF-5). */
export const INITIAL_CALL_STATUS = 'RINGING';

/** The status a live call transitions to when it is torn down normally (RF-10). */
export const COMPLETED_CALL_STATUS = 'COMPLETED';

/**
 * Spec 004 RF-10, extended by Spec 005 RF-4, RF-8: a status the rest of the
 * system may have set as a deliberate verdict. A later, generic hangup must
 * never clobber one of these, or the call history would forget why a call ended.
 *
 * The Spec 005 entries matter especially: Telnyx delivers `call.hangup` for a
 * phantom-silence hangup too, and without them every silent dial would be
 * relabelled `COMPLETED` and the user would lose the distinction between "we
 * hung up on a robot" and "we talked".
 */
export const TERMINAL_CALL_STATUSES: ReadonlySet<string> = new Set([
  COMPLETED_CALL_STATUS,
  'BLOCKED_PREFIX',
  'BLOCKED_BLACKLIST',
  'SILENCED_PROFILE',
  'ROBOCALL_BLOCKED',
  'FORWARDED_VOICEMAIL',
  'FORWARDED_SCREENING',
  'REJECTED',
  'MISSED',
  'PHANTOM_SILENCE',
  'CALLER_ABANDONED',
  // Spec 008 RF-12, RF-13: a call the user actually took, and one the caller
  // dropped during the takeover prompt. Both are deliberate verdicts that a
  // generic hangup must not rewrite to COMPLETED, or the history would claim the
  // user spoke on calls they never answered.
  'USER_ANSWERED',
  'CALLER_HANGUP',
]);

/** RF-5: the call was accepted and a ringing record now exists. */
export interface IngestedCall {
  call: Call;
  duplicate: boolean;
}

/** RF-8, RF-11: no active user owns the destination, so the call was refused. */
export interface RejectedCall {
  rejected: true;
}

function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/**
 * Spec 004 RF-5, RF-6, RF-7, RF-8, RF-9, RF-10, RF-11.
 *
 * The ingestion path is intentionally short: one existence check, one recipient
 * lookup, one insert. The unique index on `telnyx_call_control_id` is the real
 * idempotency guarantee (RF-7), so a race between two deliveries of the same
 * event resolves to a single row and the loser reads the winner's record.
 */
@Injectable()
export class InboundCallService {
  private readonly logger = new Logger(InboundCallService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly telnyxCallControl: TelnyxCallControlService,
  ) {}

  /**
   * RF-5, RF-6, RF-7, RF-9, RF-11. `call.initiated`.
   *
   * If the destination is not an active user's virtual number the call is
   * rejected at the signalling level (RF-8, RF-11) and no ringing record is
   * written, so the user is never notified.
   */
  async handleInitiatedCall(event: ParsedCallEvent): Promise<IngestedCall | RejectedCall> {
    if (!event.callControlId) {
      return { rejected: true };
    }

    const existing = await this.prisma.call.findUnique({
      where: { telnyx_call_control_id: event.callControlId },
    });
    if (existing) {
      return { call: existing, duplicate: true };
    }

    const recipient = await this.prisma.user.findFirst({
      where: { telnyx_number: event.destinationNumber },
    });

    if (!recipient || !recipient.is_active) {
      return this.reject(event, recipient ? 'USER_BUSY' : 'CALL_REJECTED');
    }

    try {
      const call = await this.prisma.call.create({
        data: {
          user_id: recipient.user_id,
          telnyx_call_control_id: event.callControlId,
          origin_number: event.originNumber,
          // Spec 004 RF-3: the instant the carrier says the call started, not
          // the instant this webhook happened to arrive.
          started_at: event.startedAt,
          final_status: INITIAL_CALL_STATUS,
        },
      });
      return { call, duplicate: false };
    } catch (error) {
      // Two deliveries of the same event can both pass the existence check. The
      // unique index rejects the second insert; the correct answer is the row
      // the first one created, not an error (RF-7).
      if (isUniqueConstraintViolation(error)) {
        const winner = await this.prisma.call.findUnique({
          where: { telnyx_call_control_id: event.callControlId },
        });
        if (winner) {
          return { call: winner, duplicate: true };
        }
      }
      throw error;
    }
  }

  /**
   * `call.answered`. The ringing record already exists (RF-5); there is no state
   * change to apply yet, so this is a deliberate no-op that keeps the dispatcher
   * total.
   */
  async handleAnsweredCall(event: ParsedCallEvent): Promise<Call | null> {
    if (!event.callControlId) {
      return null;
    }
    return this.prisma.call.findUnique({
      where: { telnyx_call_control_id: event.callControlId },
    });
  }

  /**
   * RF-10. `call.hangup`.
   *
   * The termination instant and duration are written for every call that ends,
   * but `final_status` only moves to `COMPLETED` when it is not already a
   * terminal verdict. A call blocked at signalling therefore keeps its
   * `BLOCKED_PREFIX` status and simply gains a duration of 0s.
   */
  async handleHangupCall(event: ParsedCallEvent): Promise<Call | null> {
    if (!event.callControlId) {
      return null;
    }

    const call = await this.prisma.call.findUnique({
      where: { telnyx_call_control_id: event.callControlId },
    });
    if (!call) {
      return null;
    }

    // A duplicate hangup is a no-op: the call is already finalised.
    if (call.ended_at) {
      return call;
    }

    const endedAt = new Date();
    const durationSeconds = Math.max(
      0,
      Math.floor((endedAt.getTime() - new Date(call.started_at).getTime()) / 1000),
    );

    const data: { ended_at: Date; duration_seconds: number; final_status?: string } = {
      ended_at: endedAt,
      duration_seconds: durationSeconds,
    };

    if (!TERMINAL_CALL_STATUSES.has(call.final_status)) {
      data.final_status = COMPLETED_CALL_STATUS;
    }

    return this.prisma.call.update({ where: { call_id: call.call_id }, data });
  }

  /**
   * RF-8, RF-11. Refuse the call at the carrier leg and log the diagnostic, so a
   * call to an unassigned or suspended number never rings a user and is still
   * observable in the server logs.
   */
  private async reject(
    event: ParsedCallEvent,
    cause: 'USER_BUSY' | 'CALL_REJECTED',
  ): Promise<RejectedCall> {
    this.logger.warn(
      `Rejected inbound call ${event.callControlId} to ${event.destinationNumber || '<unknown>'} ` +
        `from ${event.originNumber || ANONYMOUS_ORIGIN}: no active recipient (cause ${cause}).`,
    );
    await this.telnyxCallControl.rejectCall(event.callControlId as string, cause);
    return { rejected: true };
  }
}
