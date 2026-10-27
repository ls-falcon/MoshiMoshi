import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../../../prisma/prisma.service';
import { PersonalListService } from './personal-list.service';

/** The anonymous origin cannot be matched to any list entry (Spec 004 RF-4). */
const ANONYMOUS_ORIGIN = 'ANONYMOUS';

/** Terminal status written for a blacklist rejection (Spec 015 RF-15, RF-17). */
export const BLOCKED_BLACKLIST_STATUS = 'BLOCKED_BLACKLIST';

export interface PersonalListFilterDecision {
  /** 'ALLOW' routes to the direct-ring path and skips screening; 'BLOCK' rejects at signalling. */
  verdict: 'ALLOW' | 'BLOCK' | null;
}

/**
 * Spec 015 RF-14 through RF-18, RF-22: the pre-answer personal-list filter.
 *
 * This class decides; it does not act. It answers which list, if any, governs
 * the call, and records the verdict. The webhook controller already holds the
 * Call Control transport, so it issues the reject and the answer. The filter
 * depends only on Prisma and `PersonalListService`, which keeps
 * `FilteringModule` acyclic (it must not import `TelephonyModule`).
 *
 * Evaluation order is the contract: the whitelist is consulted before the
 * blacklist, so a whitelisted number wins even when a blocked prefix would
 * otherwise reject it (RF-14, RF-18). A list match takes precedence over every
 * adaptive, reputational or AI-based rule (RF-18).
 *
 * The filter fails open: if the per-user key cannot be derived or the lookup
 * fails, no personal-list verdict is returned and later stages still get their
 * chance to act. Silencing every call on a filter outage would be worse than
 * letting one through.
 */
@Injectable()
export class PersonalListSignalingFilterService {
  private readonly logger = new Logger(PersonalListSignalingFilterService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly personalLists: PersonalListService,
  ) {}

  /** RF-14, RF-18: decide without changing anything. */
  async evaluate(
    userId: number,
    originNumber: string,
  ): Promise<PersonalListFilterDecision> {
    if (originNumber === ANONYMOUS_ORIGIN) {
      return { verdict: null };
    }

    try {
      if (await this.personalLists.membership(userId, originNumber, 'ALLOW')) {
        return { verdict: 'ALLOW' };
      }
      if (await this.personalLists.membership(userId, originNumber, 'BLOCK')) {
        return { verdict: 'BLOCK' };
      }
    } catch (error) {
      // Fail open: a missing master key or a lookup failure must not silence
      // the user's calls. Later stages still get their chance to act.
      this.logger.error(
        `Personal-list filter failed for user ${userId}: ${
          (error as Error).message
        }`,
      );
    }

    return { verdict: null };
  }

  /**
   * RF-17: writes the immutable blacklist verdict. `duration_seconds` is 0
   * because the call was refused before it connected, and `robocall_confidence`
   * is deliberately left unset: a list rule is a configured decision, not a
   * scored one.
   *
   * Best effort by design: the carrier-side reject is what protects the
   * handset; a failed write must not undo it or fail the call.
   */
  async record(callId: number | undefined, decision: PersonalListFilterDecision): Promise<void> {
    if (callId === undefined || decision.verdict !== 'BLOCK') {
      return;
    }

    try {
      await this.prisma.call.update({
        where: { call_id: callId },
        data: {
          final_status: BLOCKED_BLACKLIST_STATUS,
          duration_seconds: 0,
          ended_at: new Date(),
        },
      });
    } catch (error) {
      this.logger.error(
        `Rejected call ${callId} but failed to record ${BLOCKED_BLACKLIST_STATUS}: ${
          (error as Error).message
        }`,
      );
    }
  }
}
