import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { PrismaService } from '../../../prisma/prisma.service';

/** RF-15: an unverified account expires after 24 consecutive hours. */
export const UNVERIFIED_ACCOUNT_TTL_MS = 24 * 60 * 60 * 1000;

/** Hourly, on the hour. The window is coarse, so a tighter schedule buys nothing. */
export const UNVERIFIED_CLEANUP_CRON = '0 * * * *';

/**
 * Without an explicit `name`, @nestjs/schedule keys the job by a random UUID,
 * which leaves it unidentifiable in logs and unreachable through
 * `SchedulerRegistry`. Naming it makes the job observable and testable.
 */
export const UNVERIFIED_CLEANUP_JOB_NAME = 'unverified-account-cleanup';

/**
 * Purges unverified accounts that were never completed (RF-15).
 *
 * Deletion, not deactivation: RF-15 requires the account to release its place so
 * the user can register again. `email` is a unique column, so a lingering row
 * would block that address from being reused; deleting the row frees it
 * outright, and the delivery logs go with it through the schema's cascade.
 *
 * `deleteMany` is a single statement, which makes the job idempotent by
 * construction: a second run over the same rows matches nothing and returns 0.
 * The request-time half of RF-15 lives in `RegistrationService.verifyCode`, so
 * behaviour stays correct for up to an hour even if this worker is down.
 */
@Injectable()
export class UnverifiedAccountCleanupService {
  private readonly logger = new Logger(UnverifiedAccountCleanupService.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron(UNVERIFIED_CLEANUP_CRON, { name: UNVERIFIED_CLEANUP_JOB_NAME })
  async purgeExpiredUnverifiedAccounts(): Promise<number> {
    const cutoff = new Date(Date.now() - UNVERIFIED_ACCOUNT_TTL_MS);

    // `is_verified: false` is the only filter that matters. A verified account
    // keeps its row, its virtual number, and its place in the unique indexes
    // regardless of age.
    const { count } = await this.prisma.user.deleteMany({
      where: {
        is_verified: false,
        created_at: { lte: cutoff },
      },
    });

    if (count > 0) {
      this.logger.log(`Purged ${count} unverified account(s) older than 24h`);
    }

    return count;
  }
}
