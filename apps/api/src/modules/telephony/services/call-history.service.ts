import { Injectable } from '@nestjs/common';
import { composeBlockedNumber } from '@moshimoshi/shared';
import {
  callStatusLabel,
  matchesHistoryCategory,
  matchesHistoryQuery,
} from '@moshimoshi/shared';
import type { CallDetail, CallHistoryCategory, CallHistoryItem } from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';

/** What a list query may ask for (Spec 004 RF-19 to RF-22). */
export interface CallHistoryQuery {
  category?: CallHistoryCategory;
  q?: string;
}

/**
 * Spec 004 RF-12, RF-17, RF-22: projects an internal Call row into the shared DTO.
 *
 * `extras` carries what the list needs but the row does not: whether a screening
 * transcript exists (the Transcritas chip) and the range that rejected the call
 * (Spec 007 RF-22). Both are optional so a plain row still projects.
 */
export function toCallHistoryItem(
  call: {
    call_id: number;
    origin_number: string;
    started_at: Date | string;
    ended_at: Date | string | null;
    duration_seconds: number;
    final_status: string;
  },
  extras: { hasTranscript?: boolean; blockedRange?: string | null } = {},
): CallHistoryItem {
  const startedAt = new Date(call.started_at);
  // A call rejected at signalling is stamped "ended" with the server clock while
  // `started_at` is the carrier's, so the two can disagree by milliseconds. The
  // projection never lets a call end before it began.
  const endedAt =
    call.ended_at === null || call.ended_at === undefined
      ? null
      : new Date(Math.max(new Date(call.ended_at).getTime(), startedAt.getTime()));

  return {
    callId: call.call_id,
    originNumber: call.origin_number,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt === null ? null : endedAt.toISOString(),
    durationSeconds: Math.max(0, call.duration_seconds),
    status: call.final_status,
    statusLabel: callStatusLabel(call.final_status),
    hasTranscript: extras.hasTranscript === true,
    blockedRange: extras.blockedRange ?? null,
  };
}

/**
 * Spec 004 RF-15: call history is always scoped by the authenticated user.
 *
 * `userId` comes from the verified token, never from a request parameter.
 *
 * ## Why the filtering is in memory
 *
 * RF-21 requires accent-insensitive matching, which in Postgres means the
 * `unaccent` extension. This database does not have it, and adding an extension to
 * satisfy one query is a larger change than the feature. A user's history is
 * bounded, so the rows are read once (newest first) and filtered here, which also
 * keeps the accent rule identical to the mobile client's own comparison.
 */
@Injectable()
export class CallHistoryService {
  constructor(private readonly prisma: PrismaService) {}

  async listForUser(
    userId: number,
    query: CallHistoryQuery = {},
  ): Promise<CallHistoryItem[]> {
    const calls = await this.prisma.call.findMany({
      where: { user_id: userId },
      orderBy: { started_at: 'desc' },
      include: {
        screening: { select: { full_transcript: true } },
      },
    });

    const ranges = await this.blockedRanges(calls.map((call) => call.blocked_prefix_id));
    const category = query.category ?? 'all';
    const text = query.q ?? '';

    return calls
      .map((call) =>
        toCallHistoryItem(call, {
          hasTranscript: (call.screening ?? null) !== null,
          blockedRange: call.blocked_prefix_id
            ? ranges.get(call.blocked_prefix_id) ?? null
            : null,
        }),
      )
      .filter(
        (item, index) =>
          matchesHistoryCategory(item, category) &&
          matchesHistoryQuery(
            { ...item, screeningTranscript: calls[index].screening?.full_transcript ?? null },
            text,
          ),
      );
  }

  /** Spec 004 RF-23: the detail adds both transcripts to the row. */
  async detailForUser(userId: number, callId: number): Promise<CallDetail | null> {
    const call = await this.prisma.call.findFirst({
      where: { call_id: callId, user_id: userId },
      include: {
        screening: { select: { full_transcript: true } },
        voicemail: { select: { transcript_text: true } },
      },
    });
    if (!call) {
      return null;
    }

    const ranges = await this.blockedRanges([call.blocked_prefix_id]);
    return {
      ...toCallHistoryItem(call, {
        hasTranscript: (call.screening ?? null) !== null,
        blockedRange: call.blocked_prefix_id ? ranges.get(call.blocked_prefix_id) ?? null : null,
      }),
      screeningTranscript: call.screening?.full_transcript ?? null,
      voicemailTranscript: call.voicemail?.transcript_text ?? null,
      // Spec 016 RF-13: the identity persists with the call, so the detail shows
      // the same carrier and risk the screening surface showed.
      carrier: call.carrier_name ?? null,
      lineType: call.line_type ?? null,
      riskScore: call.risk_score,
      riskLevel: call.risk_level ?? null,
    };
  }

  /**
   * Spec 007 RF-22: the composed range for each prefix id used by these calls.
   *
   * Read in one query rather than through a relation, because the column is a
   * display detail and adding an FK for it would tie the call table to a rule that
   * can be deleted.
   */
  private async blockedRanges(ids: Array<number | null>): Promise<Map<number, string>> {
    const wanted = [...new Set(ids.filter((id): id is number => id !== null))];
    if (wanted.length === 0) {
      return new Map();
    }

    const rows = await this.prisma.blockedPrefix.findMany({
      where: { prefix_id: { in: wanted } },
      select: { prefix_id: true, country_code: true, prefix: true },
    });

    return new Map(
      rows.map((row) => [row.prefix_id, composeBlockedNumber(row.country_code, row.prefix)]),
    );
  }
}
