import { Test } from '@nestjs/testing';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';

import {
  UNVERIFIED_CLEANUP_CRON,
  UNVERIFIED_CLEANUP_JOB_NAME,
  UnverifiedAccountCleanupService,
} from './unverified-account-cleanup.service';
import { PrismaService } from '../../../prisma/prisma.service';

type UserRow = {
  user_id: number;
  email: string;
  destination_personal_number: string;
  password_hash: string;
  telnyx_number: string | null;
  is_active: boolean;
  is_verified: boolean;
  created_at: Date;
};

const HOUR = 60 * 60 * 1000;

/** Mirrors only the query surface the cleaner uses. */
class FakePrisma {
  users: UserRow[] = [];
  logs: Array<{ log_id: number; user_id: number; status: string }> = [];
  private nextUserId = 1;
  private nextLogId = 1;

  seedUser(overrides: Partial<UserRow> = {}): UserRow {
    const user: UserRow = {
      user_id: this.nextUserId++,
      email: `user${this.nextUserId}@example.com`,
      destination_personal_number: '+51999999999',
      password_hash: '$argon2id$hash',
      telnyx_number: null,
      is_active: true,
      is_verified: false,
      created_at: new Date(),
      ...overrides,
    };
    this.users.push(user);
    return user;
  }

  seedLog(userId: number, status = 'pending') {
    this.logs.push({ log_id: this.nextLogId++, user_id: userId, status });
  }

  user = {
    /**
     * Single statement, so no transaction is needed. Prisma's `onDelete:
     * Cascade` on the log relation removes the delivery logs in the same
     * statement, which the fake mirrors explicitly.
     */
    deleteMany: jest.fn(async (args: { where: Record<string, unknown> }) => {
      const matched = this.users.filter((user) => matchesWhere(user, args.where));
      const ids = new Set(matched.map((user) => user.user_id));
      this.users = this.users.filter((user) => !ids.has(user.user_id));
      this.logs = this.logs.filter((log) => !ids.has(log.user_id));
      return { count: matched.length };
    }),
  };
}

/** Supports the boolean and comparison operators the cleaner filters on. */
function matchesWhere(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (condition !== null && typeof condition === 'object' && !(condition instanceof Date)) {
      return Object.entries(condition as Record<string, Date>).every(([operator, threshold]) => {
        const actual = row[key];
        if (!(actual instanceof Date)) return false;
        if (operator === 'gte') return actual >= threshold;
        if (operator === 'gt') return actual > threshold;
        if (operator === 'lte') return actual <= threshold;
        if (operator === 'lt') return actual < threshold;
        throw new Error(`unsupported operator ${operator}`);
      });
    }
    return row[key] === condition;
  });
}

describe('UnverifiedAccountCleanupService', () => {
  let prisma: FakePrisma;
  let service: UnverifiedAccountCleanupService;

  beforeEach(() => {
    prisma = new FakePrisma();
    service = new UnverifiedAccountCleanupService(prisma as unknown as PrismaService);
  });

  /** Ages a seeded account without depending on the wall clock. */
  function ageUser(user: UserRow, hoursAgo: number) {
    user.created_at = new Date(Date.now() - hoursAgo * HOUR);
    return user;
  }

  it('purges an unverified account older than 24 hours (RF-15)', async () => {
    const stale = ageUser(prisma.seedUser(), 24.01);

    const removed = await service.purgeExpiredUnverifiedAccounts();

    expect(removed).toBe(1);
    expect(prisma.users).toHaveLength(0);
    expect(prisma.users.map((u) => u.user_id)).not.toContain(stale.user_id);
  });

  it('keeps an unverified account that is still inside the window (RF-15)', async () => {
    prisma.seedUser();
    ageUser(prisma.users[0], 23);

    const removed = await service.purgeExpiredUnverifiedAccounts();

    expect(removed).toBe(0);
    expect(prisma.users).toHaveLength(1);
  });

  it('treats exactly 24 hours as already expired (RF-15)', async () => {
    ageUser(prisma.seedUser(), 24);

    const removed = await service.purgeExpiredUnverifiedAccounts();

    expect(removed).toBe(1);
  });

  it('never purges a verified account, however old it is (RF-15)', async () => {
    const verified = prisma.seedUser({ is_verified: true, telnyx_number: '+18005550100' });
    ageUser(verified, 24 * 30);

    const removed = await service.purgeExpiredUnverifiedAccounts();

    expect(removed).toBe(0);
    expect(prisma.users).toHaveLength(1);
    expect(prisma.users[0].telnyx_number).toBe('+18005550100');
  });

  it('purges only the stale unverified accounts and leaves the rest (RF-15)', async () => {
    ageUser(prisma.seedUser(), 30);
    ageUser(prisma.seedUser(), 25);
    prisma.seedUser();
    prisma.seedUser({ is_verified: true });

    const removed = await service.purgeExpiredUnverifiedAccounts();

    expect(removed).toBe(2);
    expect(prisma.users).toHaveLength(2);
  });

  it('removes the delivery logs of a purged account (RF-15)', async () => {
    const stale = ageUser(prisma.seedUser(), 25);
    prisma.seedLog(stale.user_id, 'pending');
    prisma.seedLog(stale.user_id, 'failed');

    await service.purgeExpiredUnverifiedAccounts();

    expect(prisma.logs).toHaveLength(0);
  });

  it('keeps the delivery logs of an account it did not purge', async () => {
    const fresh = prisma.seedUser();
    prisma.seedLog(fresh.user_id, 'pending');
    const stale = ageUser(prisma.seedUser(), 25);
    prisma.seedLog(stale.user_id, 'pending');

    await service.purgeExpiredUnverifiedAccounts();

    expect(prisma.logs).toHaveLength(1);
    expect(prisma.logs[0].user_id).toBe(fresh.user_id);
  });

  /**
   * RF-15 requires the email address and telephone number to become available
   * again. Both are unique columns, so only a physical delete can release them.
   */
  it('releases the email address and telephone number for re-registration (RF-15)', async () => {
    const stale = ageUser(
      prisma.seedUser({ email: 'taken@example.com', destination_personal_number: '+51987654321' }),
      25,
    );

    await service.purgeExpiredUnverifiedAccounts();

    const stillHoldingEmail = prisma.users.some((u) => u.email === 'taken@example.com');
    const stillHoldingNumber = prisma.users.some(
      (u) => u.destination_personal_number === '+51987654321',
    );
    expect(stillHoldingEmail).toBe(false);
    expect(stillHoldingNumber).toBe(false);
    expect(stale.user_id).toBeDefined();
  });

  it('is idempotent: a second run over the same data deletes nothing (RF-15)', async () => {
    ageUser(prisma.seedUser(), 25);

    const first = await service.purgeExpiredUnverifiedAccounts();
    const second = await service.purgeExpiredUnverifiedAccounts();

    expect(first).toBe(1);
    expect(second).toBe(0);
  });

  it('filters strictly on is_verified, never on is_active (RF-15)', async () => {
    ageUser(prisma.seedUser({ is_active: false }), 25);

    const removed = await service.purgeExpiredUnverifiedAccounts();

    expect(removed).toBe(1);
  });

  it('issues a single delete statement rather than one query per row (RF-15)', async () => {
    ageUser(prisma.seedUser(), 25);
    ageUser(prisma.seedUser(), 26);
    ageUser(prisma.seedUser(), 27);

    await service.purgeExpiredUnverifiedAccounts();

    expect(prisma.user.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('does not throw when there is nothing to purge', async () => {
    await expect(service.purgeExpiredUnverifiedAccounts()).resolves.toBe(0);
  });

  /**
   * A `@Cron` method that no scheduler ever discovers fails silently: the job
   * simply never runs and every unit test still passes. Asserting the entry in
   * the `SchedulerRegistry` is the only way to catch that, and it is the half of
   * RF-15's "background cleanup" that unit tests of the method cannot reach.
   */
  describe('scheduler wiring (RF-15)', () => {
    it('is registered with the scheduler, so the job actually fires', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [ScheduleModule.forRoot()],
        providers: [
          UnverifiedAccountCleanupService,
          { provide: PrismaService, useValue: new FakePrisma() },
        ],
      }).compile();

      await moduleRef.init();

      try {
        const registry = moduleRef.get(SchedulerRegistry);
        expect(registry.doesExist('cron', UNVERIFIED_CLEANUP_JOB_NAME)).toBe(true);
      } finally {
        await moduleRef.close();
      }
    });

    it('runs hourly on the hour', () => {
      expect(UNVERIFIED_CLEANUP_CRON).toBe('0 * * * *');
    });
  });
});
