import { TooManyRequestsException } from '../../../common/exceptions/too-many-requests.exception';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  AccountLockoutService,
  LOCKOUT_DURATION_MS,
  MAX_FAILED_ATTEMPTS,
} from './account-lockout.service';

type LockableUser = {
  user_id: number;
  failed_sign_in_attempts: number;
  locked_until: Date | null;
};

function user(overrides: Partial<LockableUser> = {}): LockableUser {
  return {
    user_id: 7,
    failed_sign_in_attempts: 0,
    locked_until: null,
    ...overrides,
  };
}

function captureThrow(action: () => void): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('AccountLockoutService', () => {
  let prisma: { user: { update: jest.Mock } };
  let service: AccountLockoutService;

  beforeEach(() => {
    prisma = { user: { update: jest.fn().mockResolvedValue(undefined) } };
    service = new AccountLockoutService(prisma as unknown as PrismaService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('uses the specified thresholds of 5 failures and 15 minutes (RF-12)', () => {
    expect(MAX_FAILED_ATTEMPTS).toBe(5);
    expect(LOCKOUT_DURATION_MS).toBe(15 * 60 * 1000);
  });

  describe('isLocked (RF-12)', () => {
    it('treats a future locked_until as locked', () => {
      expect(service.isLocked(user({ locked_until: new Date(Date.now() + 60_000) }))).toBe(true);
    });

    it('treats a null locked_until as not locked', () => {
      expect(service.isLocked(user())).toBe(false);
    });

    it('treats a past locked_until as not locked', () => {
      expect(service.isLocked(user({ locked_until: new Date(Date.now() - 1_000) }))).toBe(false);
    });

    it('treats the exact expiry instant as already expired', () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

      expect(
        service.isLocked(user({ locked_until: new Date('2026-01-01T00:00:00.000Z') })),
      ).toBe(false);
    });
  });

  describe('assertNotLocked (RF-12, RF-16)', () => {
    it('does nothing for an unlocked account', () => {
      expect(() => service.assertNotLocked(user())).not.toThrow();
    });

    it('throws 429 with a Spanish countdown message for a locked account', () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

      const error = captureThrow(() =>
        service.assertNotLocked(user({ locked_until: new Date('2026-01-01T00:15:00.000Z') })),
      );

      expect(error).toBeInstanceOf(TooManyRequestsException);
      expect((error as TooManyRequestsException).getStatus()).toBe(429);
      expect((error as Error).message).toContain('15');
      expect((error as Error).message).toMatch(/minuto/i);
    });

    it('rounds the remaining time up to the next minute for the countdown', () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

      expect(() =>
        service.assertNotLocked(user({ locked_until: new Date('2026-01-01T00:12:30.000Z') })),
      ).toThrow(/13 minutos/);
    });
  });

  describe('remainingLockMs (RF-16)', () => {
    it('returns 0 when the account is not locked', () => {
      expect(service.remainingLockMs(user())).toBe(0);
    });

    it('returns the milliseconds left while locked', () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

      expect(
        service.remainingLockMs(user({ locked_until: new Date('2026-01-01T00:10:00.000Z') })),
      ).toBe(600_000);
    });

    it('never returns a negative value once the lock has expired', () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

      expect(
        service.remainingLockMs(user({ locked_until: new Date('2025-12-31T23:59:00.000Z') })),
      ).toBe(0);
    });
  });

  describe('registerFailedAttempt (RF-12)', () => {
    it('increments the counter without locking before the fifth failure', async () => {
      const result = await service.registerFailedAttempt(user({ failed_sign_in_attempts: 3 }));

      expect(result).toEqual({ failed_sign_in_attempts: 4, locked_until: null });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { user_id: 7 },
        data: { failed_sign_in_attempts: 4, locked_until: null },
      });
    });

    it('locks the account for 15 minutes on the fifth consecutive failure', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

      const result = await service.registerFailedAttempt(user({ failed_sign_in_attempts: 4 }));

      expect(result.failed_sign_in_attempts).toBe(5);
      expect(result.locked_until?.toISOString()).toBe('2026-01-01T00:15:00.000Z');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { user_id: 7 },
        data: {
          failed_sign_in_attempts: 5,
          locked_until: new Date('2026-01-01T00:15:00.000Z'),
        },
      });
    });

    it('re-locks for 15 minutes even when a previous lock already expired', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

      const result = await service.registerFailedAttempt(
        user({
          failed_sign_in_attempts: 9,
          locked_until: new Date('2025-12-31T23:00:00.000Z'),
        }),
      );

      expect(result.locked_until?.toISOString()).toBe('2026-01-01T00:15:00.000Z');
    });
  });

  describe('resetFailedAttempts (RF-13)', () => {
    it('zeroes the counter and clears the lock after a successful sign-in', async () => {
      await service.resetFailedAttempts(7);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { user_id: 7 },
        data: { failed_sign_in_attempts: 0, locked_until: null },
      });
    });
  });
});
