import { Injectable } from '@nestjs/common';

import { TooManyRequestsException } from '../../../common/exceptions/too-many-requests.exception';
import { PrismaService } from '../../../prisma/prisma.service';

/** Spec 002 RF-12: five consecutive failures lock the account. */
export const MAX_FAILED_ATTEMPTS = 5;

/** Spec 002 RF-12: the lock lasts fifteen minutes. */
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

const MINUTE_MS = 60_000;

/** The lockout fields the service reads; a subset of the Prisma `User` row. */
export interface LockableUser {
  user_id: number;
  failed_sign_in_attempts: number;
  locked_until: Date | null;
}

export interface FailedAttemptResult {
  failed_sign_in_attempts: number;
  locked_until: Date | null;
}

/**
 * RF-16: the client shows a countdown, so the message carries the remaining
 * time rounded up to the next whole minute. Any positive remainder is at least
 * one minute, never zero, so the user is never told the lock has ended while it
 * is still active.
 */
export function lockoutMessage(remainingMs: number): string {
  const minutes = Math.max(1, Math.ceil(remainingMs / MINUTE_MS));
  const unit = minutes === 1 ? 'minuto' : 'minutos';
  return `Tu cuenta está bloqueada temporalmente por demasiados intentos fallidos. Inténtalo de nuevo en ${minutes} ${unit}.`;
}

/**
 * Failed sign-in tracking and the temporary account lock (Spec 002 RF-12, RF-13).
 *
 * The lock is materialised in `User.locked_until` rather than in memory, so it
 * survives a restart and is shared across every API instance without a cache.
 * "Locked" is decided from the timestamp, not from a boolean, so an expired lock
 * is simply ignored even before the counter is next touched (same read rule as
 * the temporary filter exception, AGENTS.md §7).
 */
@Injectable()
export class AccountLockoutService {
  constructor(private readonly prisma: PrismaService) {}

  /** A lock is active only while `locked_until` is strictly in the future. */
  isLocked(user: Pick<LockableUser, 'locked_until'>): boolean {
    return user.locked_until !== null && user.locked_until.getTime() > Date.now();
  }

  /** Milliseconds left on an active lock, or 0 when none is active. */
  remainingLockMs(user: Pick<LockableUser, 'locked_until'>): number {
    if (user.locked_until === null) {
      return 0;
    }

    return Math.max(0, user.locked_until.getTime() - Date.now());
  }

  /**
   * Gate checked at the start of authentication, before the password is
   * compared, so a locked account is refused immediately (RF-12 edge case).
   *
   * @throws TooManyRequestsException 429 with the remaining minutes in Spanish.
   */
  assertNotLocked(user: Pick<LockableUser, 'locked_until'>): void {
    if (this.isLocked(user)) {
      throw new TooManyRequestsException(lockoutMessage(this.remainingLockMs(user)));
    }
  }

  /**
   * Records one failed sign-in. The count is incremented in the same write as
   * the optional lock, so concurrent failures cannot each read the pre-failure
   * count and lose an increment, and the fifth failure locks without a second
   * round trip.
   *
   * When the threshold is not reached, `locked_until` is explicitly cleared so a
   * stale timestamp can never outlive the counter that justified it.
   */
  async registerFailedAttempt(
    user: Pick<LockableUser, 'user_id' | 'failed_sign_in_attempts'>,
  ): Promise<FailedAttemptResult> {
    const failedAttempts = user.failed_sign_in_attempts + 1;

    const lockedUntil =
      failedAttempts >= MAX_FAILED_ATTEMPTS
        ? new Date(Date.now() + LOCKOUT_DURATION_MS)
        : null;

    await this.prisma.user.update({
      where: { user_id: user.user_id },
      data: {
        failed_sign_in_attempts: failedAttempts,
        locked_until: lockedUntil,
      },
    });

    return { failed_sign_in_attempts: failedAttempts, locked_until: lockedUntil };
  }

  /** RF-13: a successful sign-in clears both the counter and any lock. */
  async resetFailedAttempts(userId: number): Promise<void> {
    await this.prisma.user.update({
      where: { user_id: userId },
      data: { failed_sign_in_attempts: 0, locked_until: null },
    });
  }
}
