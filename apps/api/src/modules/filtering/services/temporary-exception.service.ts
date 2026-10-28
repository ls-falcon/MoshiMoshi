import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { isExceptionActive } from '@moshimoshi/shared';
import type {
  ExceptionDurationMinutes,
  ExceptionMode,
  TemporaryException,
  TemporaryExceptionStatus,
} from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';

/**
 * Spec 020: the temporary "expecting a call" exception, cloud side.
 *
 * ## Ownership is hybrid
 *
 * The device owns the timer and the UI; the backend records the same window so
 * cloud routing relaxes too. Without this mirror a call to the Telnyx virtual
 * number would still be screened in the cloud before it could reach the phone.
 * Postgres is the single source of truth for the cloud copy: no Redis TTL owns
 * this lifecycle, because a key expiry is silent and fires no callback, and an
 * eviction under memory pressure could end an exception early — the wrong
 * failure direction for a call filter (AGENTS.md §7).
 *
 * ## The timestamp is the authority
 *
 * `temp_exception_active` alone is never trusted. Every read also compares
 * `exception_expires_at` with the clock, so behaviour stays correct for as long
 * as the restore job is late, and indefinitely if it never runs.
 *
 * ## The snapshot is written once per window
 *
 * `profile_status_before` / `silence_filter_before` hold the configuration the
 * exception overrode. They are written when a window starts and cleared when it
 * ends. Re-activating a live window must **not** re-snapshot, or it would capture
 * the already-relaxed values and the restore would have nothing to restore.
 */
@Injectable()
export class TemporaryExceptionService {
  private readonly logger = new Logger(TemporaryExceptionService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** RF-16: the owner's current window, with the mirror state that drives the UI. */
  async getStatus(userId: number, now: Date = new Date()): Promise<TemporaryExceptionStatus> {
    const row = await this.prisma.filteringConfig.findUnique({ where: { user_id: userId } });
    return this.toStatus(row, now);
  }

  /**
   * RF-1, RF-2, RF-8: start or replace the window.
   *
   * The device owns the timer, so when it sends the instant it is already
   * counting, that instant is used instead of one recomputed here. Recomputing
   * would push the cloud expiry later every time the mirror is retried after an
   * offline period, and cloud relaxation outliving the device's window is the
   * wrong direction for a filter. A supplied instant is still clamped to the
   * duration the user chose, so the closed set remains the ceiling.
   */
  async activate(
    userId: number,
    mode: ExceptionMode,
    minutes: ExceptionDurationMinutes,
    now: Date = new Date(),
    requestedExpiry?: Date,
  ): Promise<TemporaryExceptionStatus> {
    const config = await this.ensureConfig(userId);
    const ceiling = new Date(now.getTime() + minutes * 60_000);
    const expiresAt =
      requestedExpiry !== undefined && requestedExpiry.getTime() > now.getTime()
        ? new Date(Math.min(requestedExpiry.getTime(), ceiling.getTime()))
        : ceiling;

    // A populated snapshot means a window is still open (or expired without the
    // restore job having run). Replacing it would destroy the configuration the
    // user had before the first activation, so only the mode and expiry change.
    const windowOpen = config.profile_status_before !== null;

    const row = await this.prisma.filteringConfig.update({
      where: { user_id: userId },
      data: windowOpen
        ? {
            temp_exception_active: true,
            exception_mode: mode,
            exception_expires_at: expiresAt,
            exception_started_at: now,
          }
        : {
            profile_status_before: config.profile_status,
            silence_filter_before: config.silence_filter_active,
            profile_status: 'AVAILABLE',
            silence_filter_active: false,
            temp_exception_active: true,
            exception_mode: mode,
            exception_expires_at: expiresAt,
            exception_started_at: now,
          },
    });

    this.logger.log(
      `Exception ${windowOpen ? 'renewed' : 'activated'} for user ${userId}: ${mode} until ${expiresAt.toISOString()}.`,
    );
    return this.toStatus(row, now);
  }

  /** RF-11: cancel and restore the configuration in force before activation. */
  async cancel(userId: number, now: Date = new Date()): Promise<TemporaryExceptionStatus> {
    const config = await this.prisma.filteringConfig.findUnique({ where: { user_id: userId } });
    if (!config || config.profile_status_before === null) {
      return this.toStatus(config, now);
    }

    const row = await this.prisma.filteringConfig.update({
      where: { user_id: userId },
      data: this.restoreData(config),
    });
    this.logger.log(`Exception cancelled for user ${userId}; configuration restored.`);
    return this.toStatus(row, now);
  }

  /**
   * RF-18, RF-19: the mode in force right now, or null.
   *
   * One indexed read on the unique `user_id`, inside the 300 ms budget. It never
   * writes: a signalling decision must not create configuration as a side effect.
   * Fails open — a lookup error leaves the call on the normal path rather than
   * relaxing filtering by accident.
   */
  async activeMode(userId: number, now: Date = new Date()): Promise<ExceptionMode | null> {
    try {
      const row = await this.prisma.filteringConfig.findUnique({
        where: { user_id: userId },
        select: { temp_exception_active: true, exception_expires_at: true, exception_mode: true },
      });
      if (!row?.temp_exception_active || row.exception_expires_at === null) {
        return null;
      }
      if (row.exception_expires_at.getTime() <= now.getTime()) {
        return null;
      }
      return (row.exception_mode as ExceptionMode | null) ?? null;
    } catch (error) {
      this.logger.error(
        `Exception lookup failed for user ${userId}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /**
   * RF-10: the restore job, every 60 seconds.
   *
   * Runs in a transaction and is idempotent: it selects only windows whose
   * timestamp has passed and that are still flagged active, then clears the flag
   * and the snapshot. A second run over the same row therefore finds nothing to
   * do. The device restores its own copy from its own clock, so a late run here
   * only affects cloud routing, and `activeMode` already ignores the stale flag.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async restoreExpired(now: Date = new Date()): Promise<number> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const due = await tx.filteringConfig.findMany({
          where: {
            temp_exception_active: true,
            exception_expires_at: { lte: now },
          },
        });

        for (const row of due) {
          await tx.filteringConfig.update({
            where: { user_id: row.user_id },
            data: this.restoreData(row),
          });
        }
        return due.length;
      });
    } catch (error) {
      this.logger.error(`Exception restore job failed: ${(error as Error).message}`);
      return 0;
    }
  }

  /** RF-10, RF-11: the columns that put the pre-activation configuration back. */
  private restoreData(row: {
    profile_status: string;
    silence_filter_active: boolean;
    profile_status_before: string | null;
    silence_filter_before: boolean | null;
  }) {
    return {
      profile_status: (row.profile_status_before ?? row.profile_status) as never,
      silence_filter_active: row.silence_filter_before ?? row.silence_filter_active,
      temp_exception_active: false,
      exception_expires_at: null,
      exception_started_at: null,
      exception_mode: null,
      profile_status_before: null,
      silence_filter_before: null,
    };
  }

  /** The status projection both the API and the device read. */
  private toStatus(
    row: {
      profile_status: string;
      silence_filter_active: boolean;
      temp_exception_active: boolean;
      exception_expires_at: Date | null;
      exception_started_at: Date | null;
      exception_mode: string | null;
    } | null,
    now: Date,
  ): TemporaryExceptionStatus {
    const exception = this.toException(row);
    return {
      active: isExceptionActive(exception, now),
      exception,
      cloudActive: row?.temp_exception_active === true && isExceptionActive(exception, now),
    };
  }

  private toException(
    row: {
      temp_exception_active: boolean;
      exception_expires_at: Date | null;
      exception_started_at: Date | null;
      exception_mode: string | null;
    } | null,
  ): TemporaryException | null {
    if (
      !row?.temp_exception_active ||
      row.exception_expires_at === null ||
      row.exception_mode === null
    ) {
      return null;
    }
    return {
      mode: row.exception_mode as ExceptionMode,
      startedAt: (row.exception_started_at ?? row.exception_expires_at).toISOString(),
      expiresAt: row.exception_expires_at.toISOString(),
    };
  }

  /**
   * RF-8: the row exists from the first read onwards, so activation is an update
   * rather than a two-branch upsert everywhere else.
   */
  private async ensureConfig(userId: number) {
    return this.prisma.filteringConfig.upsert({
      where: { user_id: userId },
      create: { user_id: userId },
      update: {},
    });
  }
}
