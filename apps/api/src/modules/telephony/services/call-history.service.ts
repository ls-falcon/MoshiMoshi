import { Injectable } from '@nestjs/common';
import type { Call } from '@prisma/client';
import { callStatusLabel, type CallHistoryItem } from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';

/** Spec 004 RF-12, RF-17: projects an internal Call row into the shared DTO. */
export function toCallHistoryItem(call: Call): CallHistoryItem {
  return {
    callId: call.call_id,
    originNumber: call.origin_number,
    startedAt: new Date(call.started_at).toISOString(),
    endedAt: call.ended_at ? new Date(call.ended_at).toISOString() : null,
    durationSeconds: call.duration_seconds,
    status: call.final_status,
    statusLabel: callStatusLabel(call.final_status),
  };
}

/**
 * Spec 004 RF-15: call history is always scoped by the authenticated user.
 *
 * `userId` is supplied by the caller from the verified token, never from a
 * request parameter, so there is no path by which one user can read another's
 * calls. Newest first is the only ordering the mobile list needs.
 */
@Injectable()
export class CallHistoryService {
  constructor(private readonly prisma: PrismaService) {}

  async listForUser(userId: number): Promise<CallHistoryItem[]> {
    const calls = await this.prisma.call.findMany({
      where: { user_id: userId },
      orderBy: { started_at: 'desc' },
    });

    return calls.map(toCallHistoryItem);
  }
}
