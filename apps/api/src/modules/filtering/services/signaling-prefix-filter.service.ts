import { Injectable, Logger } from '@nestjs/common';
import { matchBlockedPrefix } from '@moshimoshi/shared';
import type { StoredPrefix } from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';

/** Terminal status written for a prefix rejection (RF-11). */
export const BLOCKED_PREFIX_STATUS = 'BLOCKED_PREFIX';

export interface PrefixFilterDecision {
  blocked: boolean;
  prefixId: number | null;
  countryCode: string | null;
  /** The composed range that matched, for logs and the history view. */
  blockedNumber: string | null;
}

/**
 * Spec 007 RF-5, RF-9, RF-10, RF-18, RF-19: the pre-answer prefix filter.
 *
 * ## This class decides; it does not act
 *
 * It answers one question — does this origin fall in one of the user's blocked
 * ranges? — and records the verdict. It deliberately does **not** issue the
 * Telnyx reject itself, and it depends only on Prisma.
 *
 * That split is what keeps the module graph acyclic. `TelephonyModule` imports
 * this module to run the filter before answering, and this module must therefore
 * not import `TelephonyModule` back (arch-avoid-circular-deps). The webhook
 * controller already holds the Call Control transport, so it issues the reject
 * and the terminal write is delegated back here. The filter stays a pure policy
 * component that can be unit-tested with no transport at all.
 *
 * ## Why this sits before the answer
 *
 * AGENTS.md §8 makes this a two-stage design. The normative 300 ms budget covers
 * the pre-answer decision; this stage *is* that decision, and it runs before the
 * call is answered and before media streaming starts. A call rejected here never
 * reaches the user's handset, which is the whole point of US-2.
 *
 * ## Why the matching is `startsWith`
 *
 * RF-5 forbids regular expressions and the shared `matchBlockedPrefix` enforces
 * it with a plain leading-character comparison. That is not incidental: this code
 * runs in front of every inbound call under a 300 ms budget, and a
 * user-supplied pattern evaluated against a caller id is a ReDoS surface with no
 * functional gain, since a prefix is by definition a run of leading digits.
 *
 * ## Why there is no cache
 *
 * The candidate set is already small — one index range per call, filtered to the
 * user's own rules — so a cache would add a coherence problem for no measurable
 * gain. Re-reading on every call is what makes the spec's edge case work: a
 * prefix registered while a call is arriving applies to every subsequent call.
 */
@Injectable()
export class SignalingPrefixFilterService {
  private readonly logger = new Logger(SignalingPrefixFilterService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** RF-5, RF-10: decide without changing anything. */
  async evaluate(userId: number, originNumber: string): Promise<PrefixFilterDecision> {
    const prefixes = await this.activePrefixes(userId);

    const match = matchBlockedPrefix(originNumber, prefixes);
    if (!match) {
      return { blocked: false, prefixId: null, countryCode: null, blockedNumber: null };
    }

    return {
      blocked: true,
      prefixId: match.prefixId,
      countryCode: match.countryCode,
      blockedNumber: match.blockedNumber,
    };
  }

  /**
   * RF-11: writes the immutable verdict, plus which rule caused it.
   *
   * `duration_seconds` is 0 because the call was refused before it connected, and
   * `robocall_confidence` is deliberately left unset: a prefix rule is a
   * configured decision, not a scored one, and conflating them would make the
   * history ambiguous.
   *
   * Best effort by design. The carrier-side reject is what protects the handset;
   * if that has already happened, a failed write must not be treated as a reason
   * to undo it or to fail the call.
   */
  async record(callId: number | undefined, decision: PrefixFilterDecision): Promise<void> {
    if (callId === undefined || !decision.blocked) {
      return;
    }

    try {
      await this.prisma.call.update({
        where: { call_id: callId },
        data: {
          final_status: BLOCKED_PREFIX_STATUS,
          blocked_prefix_id: decision.prefixId,
          duration_seconds: 0,
          ended_at: new Date(),
        },
      });
    } catch (error) {
      this.logger.error(
        `Rejected call ${callId} but failed to record ${BLOCKED_PREFIX_STATUS}: ${
          (error as Error).message
        }`,
      );
    }
  }

  /**
   * RF-19: the user's active rules, read through the composite index.
   *
   * Fails open. A filter outage must not silence every inbound call for the
   * platform; the next stage in the chain still gets its chance to act.
   */
  private async activePrefixes(userId: number): Promise<StoredPrefix[]> {
    try {
      const rows = await this.prisma.blockedPrefix.findMany({
        where: { user_id: userId, is_active: true },
      });

      return rows.map((row) => ({
        prefixId: row.prefix_id,
        countryCode: row.country_code,
        prefix: row.prefix,
        isActive: row.is_active,
      }));
    } catch (error) {
      this.logger.error(
        `Blocked-prefix lookup failed for user ${userId}: ${(error as Error).message}`,
      );
      return [];
    }
  }
}