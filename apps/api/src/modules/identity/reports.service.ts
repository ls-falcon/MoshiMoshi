import { Injectable, Logger } from '@nestjs/common';
import {
  CONCEALED_CALLER_ID,
  REPORT_FLOOR,
  REPORT_WINDOW_DAYS,
  majorityCategory,
  sanitizeReportComment,
} from '@moshimoshi/shared';
import type { ReportCategory } from '@moshimoshi/shared';

import { PrismaService } from '../../prisma/prisma.service';
import { PersonalListService } from '../filtering/services/personal-list.service';
import { computeRiskScore } from './identity.service';

/** Why a report was refused, mapped to HTTP by the controller. */
export type ReportFailure =
  | 'anonymous'
  | 'whitelisted'
  | 'own_number'
  | 'unknown_call'
  | 'call_not_ended'
  | 'unknown_number';

export type ReportOutcome =
  | { ok: true; replaced: boolean }
  | { ok: false; reason: ReportFailure };

/**
 * Spec 023: the write side of caller reputation.
 *
 * ## Anti-abuse is the feature
 *
 * A number's category moves only when at least three distinct accounts agreed on
 * it inside the window (RF-7, RF-9), and each account holds exactly one report per
 * number (RF-5, RF-6). Without both rules a single user could relabel any number,
 * which is worse than having no collaborative data at all.
 *
 * ## What a report may not touch
 *
 * A concealed caller has no number (RF-13), the user's own numbers are not other
 * people (RF-14), and a number the user whitelisted is contradicted by their own
 * list (RF-14).
 *
 * ## Why the score is recomputed here
 *
 * The scoring engine already knows how to turn a category and a report count into
 * a risk score; this service only refreshes the row it owns, so a client never
 * sends a score.
 */
@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly personalLists: PersonalListService,
  ) {}

  async submit(
    userId: number,
    callId: number,
    category: ReportCategory,
    comment: string = '',
  ): Promise<ReportOutcome> {
    // RF-18: the rating belongs to a call that has ended. The call is the
    // authority for the number, so a client cannot report one number while
    // pointing at another call.
    const call = await this.prisma.call.findFirst({
      where: { call_id: callId, user_id: userId },
      select: { origin_number: true, ended_at: true },
    });

    if (call === null) {
      return { ok: false, reason: 'unknown_call' };
    }

    if (call.ended_at === null) {
      return { ok: false, reason: 'call_not_ended' };
    }

    const phoneNumber = call.origin_number;

    if (phoneNumber === CONCEALED_CALLER_ID) {
      return { ok: false, reason: 'anonymous' };
    }

    if (await this.isWhitelisted(userId, phoneNumber)) {
      return { ok: false, reason: 'whitelisted' };
    }

    if (await this.isOwnNumber(userId, phoneNumber)) {
      return { ok: false, reason: 'own_number' };
    }

    const now = new Date();
    const since = new Date(now.getTime() - REPORT_WINDOW_DAYS * 24 * 60 * 60 * 1000);

    try {
      await this.prisma.phoneNumber.upsert({
        where: { phone_number: phoneNumber },
        create: { phone_number: phoneNumber },
        update: {},
      });

      const existing = await this.prisma.report.findUnique({
        where: { user_id_phone_number: { user_id: userId, phone_number: phoneNumber } },
        select: { report_id: true, reported_at: true },
      });

      const replaced = existing !== null && existing.reported_at >= since;

      await this.prisma.report.upsert({
        where: { user_id_phone_number: { user_id: userId, phone_number: phoneNumber } },
        create: {
          user_id: userId,
          phone_number: phoneNumber,
          reported_category: category,
          comment: sanitizeReportComment(comment),
          reported_at: now,
        },
        update: {
          reported_category: category,
          comment: sanitizeReportComment(comment),
          reported_at: now,
        },
      });

      await this.recalculate(phoneNumber, since, now);
      this.logger.log(
        `Report for ${phoneNumber} from user ${userId} ${replaced ? 'replaced' : 'stored'} (${category}).`,
      );
      return { ok: true, replaced };
    } catch (error) {
      this.logger.error(
        `Report for ${phoneNumber} failed: ${(error as Error).message}`,
      );
      return { ok: false, reason: 'unknown_number' };
    }
  }

  /**
   * RF-7 to RF-11: aggregate the window and refresh the number's category, count
   * and score. The category only moves when the floor of distinct accounts is met.
   */
  private async recalculate(phoneNumber: string, since: Date, now: Date): Promise<void> {
    const reports = await this.prisma.report.findMany({
      where: { phone_number: phoneNumber, reported_at: { gte: since } },
      select: { reported_category: true },
    });

    const number = await this.prisma.phoneNumber.findUnique({
      where: { phone_number: phoneNumber },
      select: { category: true, line_type: true },
    });

    const distinctReporters = reports.length;
    const majority =
      distinctReporters >= REPORT_FLOOR
        ? majorityCategory(reports.map((row) => row.reported_category as ReportCategory))
        : null;
    const category = majority ?? number?.category ?? 'UNIDENTIFIED';
    const lineType = number?.line_type ?? 'UNKNOWN';
    // Delivery is a positive classification: a courier is not an "unverified
    // VoIP number", so it must not inherit the VoIP risk floor (RF-10).
    const isVerified =
      category === 'OFFICIAL_ENTITY' ||
      category === 'VERIFIED_SAFE' ||
      category === 'DELIVERY';

    await this.prisma.phoneNumber.update({
      where: { phone_number: phoneNumber },
      data: {
        category: category as never,
        total_reports: distinctReporters,
        last_reported_at: now,
        risk_score: computeRiskScore(category, distinctReporters, lineType, isVerified),
      },
    });
  }

  /**
   * RF-14: a whitelisted number is the user's own statement that it is safe, so a
   * report would be contradictory. A missing hashing key is a configuration error;
   * treating it as "not whitelisted" keeps reporting usable instead of failing
   * every request.
   */
  private async isWhitelisted(userId: number, phoneNumber: string): Promise<boolean> {
    try {
      return await this.personalLists.membership(userId, phoneNumber, 'ALLOW');
    } catch (error) {
      this.logger.warn(
        `Whitelist check failed for user ${userId}: ${(error as Error).message}`,
      );
      return false;
    }
  }

  /** RF-14: the user's own destination or virtual number is not someone else. */
  private async isOwnNumber(userId: number, phoneNumber: string): Promise<boolean> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { user_id: userId },
        select: { destination_personal_number: true, telnyx_number: true },
      });
      return (
        user?.destination_personal_number === phoneNumber || user?.telnyx_number === phoneNumber
      );
    } catch {
      return false;
    }
  }
}
