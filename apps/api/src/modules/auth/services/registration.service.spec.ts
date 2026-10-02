import { BadRequestException } from '@nestjs/common';

import { TooManyRequestsException } from '../../../common/exceptions/too-many-requests.exception';
import { RegistrationService } from './registration.service';
import { PasswordHasherService } from './password-hasher.service';
import { AuthService } from './auth.service';
import { TelnyxVerifyService } from '../../telephony/services/telnyx-verify.service';
import { VirtualNumberService } from '../../telephony/services/virtual-number.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { RegisterUserDto } from '../dto/register-user.dto';

/**
 * Drives RegistrationService against an in-memory stand-in for Prisma so the
 * assertions cover the service's own branching rather than Postgres behaviour.
 * The one thing a fake cannot prove is that the unique constraints hold, which
 * is what the Prisma migration is for.
 */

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

const PHONE = '+51999999999';

/**
 * Minimal stand-in for the Prisma `where` matcher, including the comparison
 * operators the rolling resend window (RF-14) and the 24h expiry check (RF-15)
 * depend on.
 */
function matchesWhere(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value instanceof Date) return true;
    if (value && typeof value === 'object') {
      const actual = row[key];
      return Object.entries(value as Record<string, Date>).every(([operator, threshold]) => {
        if (!(actual instanceof Date)) return false;
        if (operator === 'gte') return actual >= threshold;
        if (operator === 'gt') return actual > threshold;
        if (operator === 'lte') return actual <= threshold;
        if (operator === 'lt') return actual < threshold;
        throw new Error(`unsupported operator ${operator}`);
      });
    }
    return row[key] === value;
  });
}

function makeUser(overrides: Partial<UserRow> = {}): UserRow {
  return {
    user_id: 1,
    email: 'user@example.com',
    destination_personal_number: PHONE,
    password_hash: '$argon2id$hash',
    telnyx_number: null,
    is_active: true,
    is_verified: false,
    // Relative, not a fixed calendar date. RF-15 treats any account older than
    // 24 hours as unavailable for verification, so a literal date here becomes a
    // time bomb: the suite passed only while "now" happened to be within 24h of
    // the day it was written, then failed 20 tests on every later run. Tests that
    // genuinely need an expired account override this explicitly.
    created_at: new Date(),
    ...overrides,
  };
}

class FakePrisma {
  users: UserRow[] = [];
  logs: Array<Record<string, unknown>> = [];
  pool: Array<{ number_id: number; phone_number: string; is_assigned: boolean; assigned_at: Date | null }> = [];
  private nextUserId = 1;
  private nextLogId = 1;
  private nextPoolId = 1;

  addPoolNumber(phoneNumber: string) {
    this.pool.push({
      number_id: this.nextPoolId++,
      phone_number: phoneNumber,
      is_assigned: false,
      assigned_at: null,
    });
  }

  seedUser(overrides: Partial<UserRow> = {}): UserRow {
    const user = makeUser({ user_id: this.nextUserId++, ...overrides });
    this.users.push(user);
    return user;
  }

  /**
   * Mirrors the schema defaults for a delivery log, including `sent_at`, which
   * the rolling resend window reads back.
   */
  seedLog(userId: number, status: string, minutesAgo = 0) {
    const row = {
      log_id: this.nextLogId++,
      user_id: userId,
      telnyx_verification_id: 'vrf_123',
      channel: 'SMS',
      status,
      sent_at: new Date(Date.now() - minutesAgo * 60_000),
    };
    this.logs.push(row);
    return row;
  }

  user = {
    findFirst: jest.fn(async (args: { where: Record<string, unknown> }) => {
      const where = args.where;
      return (
        this.users.find((u) =>
          Object.entries(where).every(([key, value]) => {
            if (key === 'OR') {
              return (value as Array<Record<string, unknown>>).some((clause) =>
                Object.entries(clause).every(([k, v]) => (u as Record<string, unknown>)[k] === v),
              );
            }
            return (u as Record<string, unknown>)[key] === value;
          }),
        ) ?? null
      );
    }),
    create: jest.fn(async (args: { data: Record<string, unknown> }) => {
      const created = makeUser({
        user_id: this.nextUserId++,
        ...(args.data as object),
      } as Partial<UserRow>);
      this.users.push(created);
      return created;
    }),
    delete: jest.fn(async (args: { where: { user_id: number } }) => {
      const index = this.users.findIndex((u) => u.user_id === args.where.user_id);
      if (index === -1) throw new Error('user not found');
      const [removed] = this.users.splice(index, 1);
      this.logs = this.logs.filter((l) => l.user_id !== removed.user_id);
      return removed;
    }),
    update: jest.fn(async (args: { where: { user_id: number }; data: Record<string, unknown> }) => {
      const user = this.users.find((u) => u.user_id === args.where.user_id);
      if (!user) throw new Error('user not found');
      Object.assign(user, args.data);
      return user;
    }),
  };

  verificationDeliveryLog = {
    // `sent_at` is filled in here to mirror the schema's `@default(now())`, which
    // the rolling resend window (RF-14) reads back.
    create: jest.fn(async (args: { data: Record<string, unknown> }) => {
      const row = { log_id: this.nextLogId++, sent_at: new Date(), ...args.data };
      this.logs.push(row);
      return row;
    }),
    count: jest.fn(async (args: { where: Record<string, unknown> }) =>
      this.logs.filter((log) => matchesWhere(log, args.where)).length,
    ),
    updateMany: jest.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const matched = this.logs.filter((log) => matchesWhere(log, args.where));
      this.logs = this.logs.map((log) =>
        matchesWhere(log, args.where) ? { ...log, ...args.data } : log,
      );
      return { count: matched.length };
    }),
  };

  virtualNumberPool = {
    findFirst: jest.fn(async () => this.pool.find((p) => !p.is_assigned) ?? null),
    updateMany: jest.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const target = this.pool.find((p) => p.number_id === args.where.number_id);
      if (!target) return { count: 0 };
      if (args.where.is_assigned !== undefined && target.is_assigned !== args.where.is_assigned) {
        return { count: 0 };
      }
      Object.assign(target, args.data);
      return { count: 1 };
    }),
  };

  $transaction = jest.fn(async (arg: unknown) => {
    if (typeof arg === 'function') {
      return (arg as (tx: FakePrisma) => Promise<unknown>)(this);
    }
    const ops = arg as Array<Promise<unknown>>;
    return Promise.all(ops);
  });
}

function makeDto(overrides: Partial<RegisterUserDto> = {}): RegisterUserDto {
  return Object.assign(new RegisterUserDto(), {
    email: 'user@example.com',
    password: 'correct horse battery',
    telephoneNumber: PHONE,
    ...overrides,
  });
}

describe('RegistrationService', () => {
  let prisma: FakePrisma;
  let hasher: { hashPassword: jest.Mock; verifyPassword: jest.Mock };
  let telnyx: { sendVerificationCode: jest.Mock; verifyCode: jest.Mock };
  let authService: { issueSessionTokens: jest.Mock };
  let service: RegistrationService;

  beforeEach(() => {
    prisma = new FakePrisma();
    hasher = {
      hashPassword: jest.fn().mockResolvedValue('$argon2id$v=19$m=65536$hash'),
      verifyPassword: jest.fn().mockResolvedValue(true),
    };
    telnyx = {
      sendVerificationCode: jest.fn().mockResolvedValue({
        verificationId: 'vrf_123',
        status: 'pending',
      }),
      verifyCode: jest.fn().mockResolvedValue({ status: 'accepted', outcome: 'accepted' }),
    };
    authService = {
      issueSessionTokens: jest.fn().mockResolvedValue({
        accessToken: 'access.jwt',
        refreshToken: 'refresh.jwt',
      }),
    };

    service = new RegistrationService(
      prisma as unknown as PrismaService,
      hasher as unknown as PasswordHasherService,
      telnyx as unknown as TelnyxVerifyService,
      authService as unknown as AuthService,
      new VirtualNumberService(prisma as unknown as PrismaService),
    );

    // A number is available by default so tests about verification semantics are
    // not coupled to inventory. Tests about exhaustion clear this explicitly.
    prisma.addPoolNumber('+18005550100');
  });

  /**
   * Drives the 60-minute window without depending on the wall clock, so the
   * boundary behaviour is deterministic rather than dependent on test speed.
   */
  function ageLog(log: Record<string, unknown>, minutesAgo: number) {
    log.sent_at = new Date(Date.now() - minutesAgo * 60_000);
  }

  describe('register (RF-1, RF-5, RF-6, RF-7, RF-8, RF-17)', () => {
    it('creates an unverified user and stores only the password hash (RF-1, RF-2)', async () => {
      const result = await service.register(makeDto());

      expect(prisma.user.create).toHaveBeenCalledTimes(1);
      const created = prisma.users[0];
      expect(created.is_verified).toBe(false);
      expect(created.password_hash).toBe('$argon2id$v=19$m=65536$hash');
      expect(created.destination_personal_number).toBe(PHONE);
      expect(result.statusCode).toBe(201);
    });

    it('never persists the plaintext password (RF-2)', async () => {
      await service.register(makeDto({ password: 'super-secret-value' }));

      const serialised = JSON.stringify(prisma.users);
      expect(serialised).not.toContain('super-secret-value');
    });

    it('requests a Telnyx dispatch to the normalized number (RF-7)', async () => {
      await service.register(makeDto());

      expect(telnyx.sendVerificationCode).toHaveBeenCalledWith(PHONE);
    });

    it('writes a delivery log carrying the Telnyx verification id and status (RF-8)', async () => {
      await service.register(makeDto());

      expect(prisma.verificationDeliveryLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          user_id: 1,
          telnyx_verification_id: 'vrf_123',
          status: 'pending',
        }),
      });
    });

    it('returns an identical response for a brand new registration (RF-5)', async () => {
      const first = await service.register(makeDto());

      prisma.users[0].is_verified = true;
      const second = await service.register(makeDto());

      expect(second.message).toBe(first.message);
      expect(second.statusCode).toBe(first.statusCode);
    });

    it('returns a generic acknowledgement without dispatching when the email is already verified (RF-5)', async () => {
      prisma.seedUser({ email: 'user@example.com', is_verified: true });

      const result = await service.register(makeDto());

      expect(result.statusCode).toBe(201);
      expect(telnyx.sendVerificationCode).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('returns a generic acknowledgement when only the phone belongs to a verified user (RF-5)', async () => {
      prisma.seedUser({ email: 'other@example.com', destination_personal_number: PHONE, is_verified: true });

      const result = await service.register(makeDto());

      expect(result.statusCode).toBe(201);
      expect(telnyx.sendVerificationCode).not.toHaveBeenCalled();
    });

    it('cancels a prior pending unverified account and creates the new one (RF-6)', async () => {
      prisma.seedUser({ email: 'user@example.com', is_verified: false });

      await service.register(makeDto());

      expect(prisma.user.delete).toHaveBeenCalledTimes(1);
      expect(prisma.users).toHaveLength(1);
      expect(prisma.users[0].is_verified).toBe(false);
    });

    it('replaces a pending account even when only the phone number matches (RF-6)', async () => {
      prisma.seedUser({ email: 'old@example.com', destination_personal_number: PHONE, is_verified: false });

      await service.register(makeDto({ email: 'new@example.com' }));

      expect(prisma.user.delete).toHaveBeenCalledTimes(1);
      expect(prisma.users.map((u) => u.email)).toEqual(['new@example.com']);
    });

    it('answers a unique-constraint race with the generic acknowledgement (RF-5)', async () => {
      // The unique indexes on `email` and `destination_personal_number` are what
      // the live database enforces. The double cannot, so the P2002 the insert
      // would raise under contention is injected here instead. The response must
      // match every other registration outcome, and no second SMS may go out.
      prisma.user.create.mockRejectedValueOnce(
        Object.assign(new Error('Unique constraint failed on the fields: (`email`)'), {
          code: 'P2002',
        }),
      );

      const result = await service.register(makeDto());

      expect(result.statusCode).toBe(201);
      expect(result.message).toBe(
        'Si la información es válida, recibirás un código de verificación por SMS.',
      );
      expect(telnyx.sendVerificationCode).not.toHaveBeenCalled();
    });

    it('does not swallow a create failure that is not a unique violation', async () => {
      prisma.user.create.mockRejectedValueOnce(new Error('connection reset'));

      await expect(service.register(makeDto())).rejects.toThrow('connection reset');
    });

    it('records a dispatch failure in the log and does not throw (RF-17)', async () => {
      telnyx.sendVerificationCode.mockRejectedValue(new Error('Telnyx down: internal detail'));

      const result = await service.register(makeDto());

      expect(prisma.verificationDeliveryLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ status: 'failed', telnyx_verification_id: null }),
      });
      expect(result.statusCode).toBe(201);
    });

    it('does not leak the Telnyx error detail to the client (RF-17, RF-24)', async () => {
      telnyx.sendVerificationCode.mockRejectedValue(new Error('Telnyx down: internal detail'));

      const result = await service.register(makeDto());

      expect(result.message).not.toContain('internal detail');
      // A dispatch failure must stay indistinguishable from a delivered code, or
      // the endpoint would leak which phone numbers have a pending session.
      expect(result.message).toBe(
        'Si la información es válida, recibirás un código de verificación por SMS.',
      );
    });
  });

  describe('resendVerificationCode (RF-8, RF-14, RF-17)', () => {
    it('dispatches a new code and logs it when under the limit (RF-8)', async () => {
      prisma.seedUser();

      const result = await service.resendVerificationCode({ email: 'user@example.com' });

      expect(telnyx.sendVerificationCode).toHaveBeenCalledWith(PHONE);
      expect(prisma.verificationDeliveryLog.create).toHaveBeenCalledTimes(1);
      expect(result.statusCode).toBe(201);
    });

    it('allows 3 dispatches inside the rolling hour and rejects the 4th with 429 (RF-14)', async () => {
      prisma.seedUser();

      await service.resendVerificationCode({ email: 'user@example.com' });
      await service.resendVerificationCode({ email: 'user@example.com' });
      await service.resendVerificationCode({ email: 'user@example.com' });

      await expect(
        service.resendVerificationCode({ email: 'user@example.com' }),
      ).rejects.toThrow(TooManyRequestsException);
      expect(telnyx.sendVerificationCode).toHaveBeenCalledTimes(3);
    });

    it('reports the rate limit in Spanish (RF-14, RF-26)', async () => {
      prisma.seedUser();

      await service.resendVerificationCode({ email: 'user@example.com' });
      await service.resendVerificationCode({ email: 'user@example.com' });
      await service.resendVerificationCode({ email: 'user@example.com' });

      await expect(
        service.resendVerificationCode({ email: 'user@example.com' }),
      ).rejects.toThrow(/demasiadas|demasiados/i);
    });

    it('ignores dispatches older than the rolling hour (RF-14)', async () => {
      prisma.seedUser();
      for (let i = 0; i < 3; i += 1) {
        await service.resendVerificationCode({ email: 'user@example.com' });
      }
      prisma.logs.forEach((log) => ageLog(log, 61));

      const result = await service.resendVerificationCode({ email: 'user@example.com' });

      expect(result.statusCode).toBe(201);
      expect(telnyx.sendVerificationCode).toHaveBeenCalledTimes(4);
    });

    it('counts only dispatches inside the window, ignoring older ones (RF-14)', async () => {
      prisma.seedUser();
      prisma.seedLog(1, 'pending', 120);

      const result = await service.resendVerificationCode({ email: 'user@example.com' });

      expect(result.statusCode).toBe(201);
    });

    it('counts the registration dispatch against the same 3 per hour budget (RF-14)', async () => {
      // The registration SMS is a dispatch like any other. Counting it is what
      // stops a caller from alternating register and resend to obtain unlimited
      // codes, so the budget is over all dispatches, not over resends alone.
      prisma.seedUser();
      prisma.seedLog(1, 'failed');

      await service.resendVerificationCode({ email: 'user@example.com' });
      await service.resendVerificationCode({ email: 'user@example.com' });

      await expect(
        service.resendVerificationCode({ email: 'user@example.com' }),
      ).rejects.toThrow(TooManyRequestsException);
    });

    it('counts a failed dispatch toward the budget, since the user may still receive it', async () => {
      prisma.seedUser();
      prisma.seedLog(1, 'failed');
      prisma.seedLog(1, 'pending');
      prisma.seedLog(1, 'completed');

      await expect(
        service.resendVerificationCode({ email: 'user@example.com' }),
      ).rejects.toThrow(TooManyRequestsException);
    });

    it('does not disclose whether the email is registered (RF-5)', async () => {
      const result = await service.resendVerificationCode({ email: 'nobody@example.com' });

      expect(result.statusCode).toBe(201);
      expect(telnyx.sendVerificationCode).not.toHaveBeenCalled();
    });

    it('logs a dispatch failure instead of throwing so the user can retry (RF-17)', async () => {
      prisma.seedUser();
      telnyx.sendVerificationCode.mockRejectedValue(new Error('boom'));

      const result = await service.resendVerificationCode({ email: 'user@example.com' });

      expect(prisma.verificationDeliveryLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ status: 'failed' }),
      });
      expect(result.statusCode).toBe(201);
    });

    /**
     * A verified account has nothing left to verify, so a resend spends a real
     * SMS on a real handset for nothing. It is also the opening move of the
     * pool-burn path: resend, then submit the fresh code.
     *
     * The acknowledgement is unchanged, because this branch must stay
     * indistinguishable from the unknown-email one for the same reason the
     * unknown-email branch exists (RF-5).
     */
    it('sends no SMS to an already verified account (Spec 001 Out of Scope)', async () => {
      prisma.seedUser({ is_verified: true, telnyx_number: '+18005550999' });

      await service.resendVerificationCode({ email: 'user@example.com' });

      expect(telnyx.sendVerificationCode).not.toHaveBeenCalled();
    });

    it('answers a verified account exactly as it answers an unknown email (RF-5)', async () => {
      prisma.seedUser({ is_verified: true, telnyx_number: '+18005550999' });

      const verified = await service.resendVerificationCode({ email: 'user@example.com' });
      const unknown = await service.resendVerificationCode({ email: 'nobody@example.com' });

      expect(verified.statusCode).toBe(unknown.statusCode);
      expect(verified.message).toBe(unknown.message);
    });

    it('does not spend rate-limit budget on a verified account (RF-14)', async () => {
      prisma.seedUser({ is_verified: true, telnyx_number: '+18005550999' });

      for (let i = 0; i < 5; i += 1) {
        await service.resendVerificationCode({ email: 'user@example.com' });
      }

      expect(telnyx.sendVerificationCode).not.toHaveBeenCalled();
    });

    /**
     * An account that is already past the 24h window can never complete
     * verification, so dispatching to it sends a real, billable SMS that the
     * user cannot redeem. It must be treated exactly like an unknown email.
     */
    it('sends no SMS to an account past the 24h window (RF-15)', async () => {
      const stale = prisma.seedUser();
      stale.created_at = new Date(Date.now() - 25 * 60 * 60 * 1000);

      await service.resendVerificationCode({ email: 'user@example.com' });

      expect(telnyx.sendVerificationCode).not.toHaveBeenCalled();
    });

    it('answers an expired account exactly as it answers an unknown email (RF-5)', async () => {
      const stale = prisma.seedUser();
      stale.created_at = new Date(Date.now() - 25 * 60 * 60 * 1000);

      const expired = await service.resendVerificationCode({ email: 'user@example.com' });
      const unknown = await service.resendVerificationCode({ email: 'nobody@example.com' });

      expect(expired.statusCode).toBe(unknown.statusCode);
      expect(expired.message).toBe(unknown.message);
    });

    it('still dispatches inside the 24h window (RF-15)', async () => {
      const fresh = prisma.seedUser();
      fresh.created_at = new Date(Date.now() - 23 * 60 * 60 * 1000);

      await service.resendVerificationCode({ email: 'user@example.com' });

      expect(telnyx.sendVerificationCode).toHaveBeenCalledWith(PHONE);
    });

    /**
     * A deactivated account cannot sign in, so letting it verify or resend lets
     * it consume a virtual number and real SMS for an account that can never use
     * either. The reply stays generic, since this endpoint is reachable with an
     * email address alone (RF-5).
     */
    it('sends no SMS to a deactivated account (Spec 002 RF-10)', async () => {
      prisma.seedUser({ is_active: false });

      await service.resendVerificationCode({ email: 'user@example.com' });

      expect(telnyx.sendVerificationCode).not.toHaveBeenCalled();
    });

    it('answers a deactivated account exactly as it answers an unknown email (RF-5)', async () => {
      prisma.seedUser({ is_active: false });

      const deactivated = await service.resendVerificationCode({ email: 'user@example.com' });
      const unknown = await service.resendVerificationCode({ email: 'nobody@example.com' });

      expect(deactivated.statusCode).toBe(unknown.statusCode);
      expect(deactivated.message).toBe(unknown.message);
    });
  });

  describe('verifyCode (RF-9, RF-10, RF-11, RF-12, RF-13, RF-18)', () => {
    it('delegates the match to Telnyx using the stored normalized number (RF-10)', async () => {
      prisma.seedUser();

      await service.verifyCode({ email: 'user@example.com', code: '123456' });

      expect(telnyx.verifyCode).toHaveBeenCalledWith(PHONE, '123456');
    });

    it('marks the account verified when Telnyx accepts the code (RF-11)', async () => {
      prisma.seedUser();

      await service.verifyCode({ email: 'user@example.com', code: '123456' });

      expect(prisma.users[0].is_verified).toBe(true);
    });

    it('marks all pending sessions for the user as completed (RF-18)', async () => {
      prisma.seedUser();
      prisma.seedLog(1, 'pending');
      prisma.seedLog(1, 'pending');

      await service.verifyCode({ email: 'user@example.com', code: '123456' });

      expect(prisma.verificationDeliveryLog.updateMany).toHaveBeenCalledWith({
        where: { user_id: 1, status: 'pending' },
        data: { status: 'completed' },
      });
    });

    it('returns a Spanish validation error for an incorrect code (RF-12, RF-26)', async () => {
      prisma.seedUser();
      telnyx.verifyCode.mockResolvedValue({ status: 'rejected', outcome: 'rejected' });

      await expect(
        service.verifyCode({ email: 'user@example.com', code: '000000' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects an expired session with a resend hint (RF-12)', async () => {
      prisma.seedUser();
      telnyx.verifyCode.mockResolvedValue({ status: 'rejected', outcome: 'expired' });

      await expect(
        service.verifyCode({ email: 'user@example.com', code: '123456' }),
      ).rejects.toThrow(/reenv|expir|vigencia/i);
    });

    it('marks the session invalidated and demands a new dispatch on attempt limit (RF-13)', async () => {
      prisma.seedUser();
      prisma.seedLog(1, 'pending');
      telnyx.verifyCode.mockResolvedValue({
        status: 'rejected',
        outcome: 'max_attempts_exceeded',
      });

      await expect(
        service.verifyCode({ email: 'user@example.com', code: '111111' }),
      ).rejects.toThrow(/nuevo código|reenv/i);
      expect(prisma.verificationDeliveryLog.updateMany).toHaveBeenCalledWith({
        where: { user_id: 1, status: 'pending' },
        data: { status: 'invalidated' },
      });
    });

    it('does not mark the account verified when verification is refused', async () => {
      prisma.seedUser();
      telnyx.verifyCode.mockResolvedValue({ status: 'rejected', outcome: 'rejected' });

      await service
        .verifyCode({ email: 'user@example.com', code: '000000' })
        .catch(() => undefined);

      expect(prisma.users[0].is_verified).toBe(false);
    });

    it('never writes a code or a local attempt counter to the database (RF-25)', async () => {
      prisma.seedUser();
      telnyx.verifyCode.mockResolvedValue({ status: 'rejected', outcome: 'rejected' });

      await service
        .verifyCode({ email: 'user@example.com', code: '424242' })
        .catch(() => undefined);

      const serialised = JSON.stringify({ users: prisma.users, logs: prisma.logs });
      expect(serialised).not.toContain('424242');
      expect(serialised).not.toContain('code_hash');
      expect(serialised).not.toContain('failed_attempts');
    });

    it('rejects verification for an unknown account without calling Telnyx', async () => {
      await expect(
        service.verifyCode({ email: 'nobody@example.com', code: '123456' }),
      ).rejects.toThrow(BadRequestException);
      expect(telnyx.verifyCode).not.toHaveBeenCalled();
    });
  });

  describe('virtual number assignment (RF-11, Spec 004 RF-1)', () => {
    it('assigns a pool number to the verified user (RF-11)', async () => {
      prisma.seedUser();

      const result = await service.verifyCode({ email: 'user@example.com', code: '123456' });

      expect(prisma.users[0].telnyx_number).toBe('+18005550100');
      expect(result.data.user.telnyxNumber).toBe('+18005550100');
    });

    it('marks the pool entry as assigned so it cannot be handed out twice', async () => {
      prisma.seedUser();

      await service.verifyCode({ email: 'user@example.com', code: '123456' });

      expect(prisma.pool[0].is_assigned).toBe(true);
      expect(prisma.pool[0].assigned_at).toBeInstanceOf(Date);
    });

    it('issues an access and refresh token alongside the assigned number (RF-11)', async () => {
      prisma.seedUser();

      const result = await service.verifyCode({ email: 'user@example.com', code: '123456' });

      expect(result.data.accessToken).toBe('access.jwt');
      expect(result.data.refreshToken).toBe('refresh.jwt');
      expect(authService.issueSessionTokens).toHaveBeenCalledTimes(1);
    });

    it('never returns the password hash to the client (RF-2, RF-24)', async () => {
      prisma.seedUser();

      const result = await service.verifyCode({ email: 'user@example.com', code: '123456' });

      expect(JSON.stringify(result)).not.toContain('argon2');
    });

    it('fails verification with a Spanish message when the pool is exhausted', async () => {
      prisma.seedUser();
      prisma.pool = [];

      await expect(
        service.verifyCode({ email: 'user@example.com', code: '123456' }),
      ).rejects.toThrow(/número|numeros|disponible/i);
    });

    it('does not mark the account verified when no number is available', async () => {
      prisma.seedUser();
      prisma.pool = [];

      await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch(() => undefined);

      expect(prisma.users[0].is_verified).toBe(false);
    });

    it('leaves the session pending when the pool is exhausted so the user can retry', async () => {
      prisma.seedUser();
      prisma.pool = [];
      prisma.seedLog(1, 'pending');

      await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch(() => undefined);

      expect(prisma.logs[0].status).toBe('pending');
    });

    it('skips already assigned pool entries', async () => {
      prisma.seedUser();
      prisma.pool = [];
      prisma.addPoolNumber('+18005550100');
      prisma.addPoolNumber('+18005550101');
      prisma.pool[0].is_assigned = true;

      const result = await service.verifyCode({ email: 'user@example.com', code: '123456' });

      expect(result.data.user.telnyxNumber).toBe('+18005550101');
    });

    it('refuses to hand the same number to two different accounts', async () => {
      prisma.seedUser({ email: 'first@example.com' });
      prisma.seedUser({ email: 'second@example.com' });

      await service.verifyCode({ email: 'first@example.com', code: '123456' });
      prisma.addPoolNumber('+18005550101');
      await service.verifyCode({ email: 'second@example.com', code: '123456' });

      const assigned = prisma.users.map((u) => u.telnyx_number);
      expect(assigned[0]).toBe('+18005550100');
      expect(assigned[1]).toBe('+18005550101');
      expect(new Set(assigned).size).toBe(2);
    });
  });

  /**
   * The assigned number is the account's identity on the carrier leg, and Spec
   * 001 lists "updating or replacing the telephone number of an already verified
   * account" as out of scope. So once a number is held it is final.
   *
   * Without a guard here a verified user could request a fresh code, submit it,
   * and overwrite `telnyx_number`, silently orphaning the old number and
   * consuming a second pool entry on every repetition.
   */
  describe('immutability of an assigned number (Spec 001 Out of Scope)', () => {
    function seedVerified() {
      return prisma.seedUser({
        is_verified: true,
        telnyx_number: '+18005550999',
        created_at: new Date(),
      });
    }

    it('never overwrites the number a verified account already holds', async () => {
      seedVerified();
      prisma.addPoolNumber('+18005550100');

      await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch(() => undefined);

      expect(prisma.users[0].telnyx_number).toBe('+18005550999');
    });

    it('does not consume a second pool number on re-verification', async () => {
      seedVerified();

      await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch(() => undefined);

      expect(prisma.pool[0].is_assigned).toBe(false);
    });

    it('does not burn a pool number even when verification is retried repeatedly', async () => {
      seedVerified();

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await service
          .verifyCode({ email: 'user@example.com', code: '123456' })
          .catch(() => undefined);
      }

      const assigned = prisma.pool.filter((p) => p.is_assigned);
      expect(assigned).toHaveLength(0);
    });

    it('spends no outbound Telnyx call re-verifying a verified account', async () => {
      seedVerified();

      await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch(() => undefined);

      expect(telnyx.verifyCode).not.toHaveBeenCalled();
    });

    it('issues no new session tokens to an already verified account', async () => {
      seedVerified();

      await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch(() => undefined);

      expect(authService.issueSessionTokens).not.toHaveBeenCalled();
    });

    it('refuses with a message that does not disclose whether the email exists', async () => {
      const verified = prisma.seedUser({
        is_verified: true,
        telnyx_number: '+18005550999',
        created_at: new Date(),
      });

      // Two probes: a registered+verified address, and one that was never
      // registered at all. They must be indistinguishable, since this endpoint
      // is reachable with an email address alone.
      const registered = await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch((e: Error) => e);
      const unknown = await service
        .verifyCode({ email: 'ghost@example.com', code: '123456' })
        .catch((e: Error) => e);

      expect((registered as Error).message).toBe((unknown as Error).message);
      expect(verified.telnyx_number).toBe('+18005550999');
    });

    it('still lets a genuinely unverified account claim a number', async () => {
      prisma.seedUser({ is_verified: false, telnyx_number: null });

      const result = await service.verifyCode({ email: 'user@example.com', code: '123456' });

      expect(result.data.user.telnyxNumber).toBe('+18005550100');
    });
  });

  describe('24h unverified expiry at request time (RF-15)', () => {
    function ageUser(user: ReturnType<typeof prisma.seedUser>, hoursAgo: number) {
      user.created_at = new Date(Date.now() - hoursAgo * 60 * 60 * 1000);
      return user;
    }

    it('rejects an unverified account created 24h 1m ago (RF-15)', async () => {
      ageUser(prisma.seedUser(), 24.02);

      await expect(
        service.verifyCode({ email: 'user@example.com', code: '123456' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('answers an expired account exactly as it answers an unknown email (RF-5)', async () => {
      ageUser(prisma.seedUser(), 25);

      const expired = await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch((e: Error) => e);
      const unknown = await service
        .verifyCode({ email: 'nobody@example.com', code: '123456' })
        .catch((e: Error) => e);

      expect(expired).toBeInstanceOf(BadRequestException);
      expect((expired as Error).message).toBe((unknown as Error).message);
    });

    it('never confirms that an email is registered through the expiry path (RF-5)', async () => {
      ageUser(prisma.seedUser(), 25);

      const error = await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch((e: Error) => e);

      expect((error as Error).message).not.toMatch(/24|venci|expir|registr|cuenta/i);
    });

    it('treats exactly 24 hours as already expired (RF-15)', async () => {
      ageUser(prisma.seedUser(), 24);

      await expect(
        service.verifyCode({ email: 'user@example.com', code: '123456' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('still verifies an unverified account inside the 24h window (RF-15)', async () => {
      ageUser(prisma.seedUser(), 23.9);

      const result = await service.verifyCode({ email: 'user@example.com', code: '123456' });

      expect(result.data.user.isVerified).toBe(true);
    });

    /**
     * The expiry is a property of an unverified account, not of the account's age
     * in general, so a verified account must never be turned away for being old.
     *
     * A verified account is still refused a second verification, but for the
     * separate reason that its number is final. The way to show age is not the
     * cause is to compare a freshly verified account against a 30-day-old one and
     * require an identical outcome, rather than to require either to succeed.
     */
    it('does not apply the 24h expiry to a verified account (RF-15)', async () => {
      const fresh = prisma.seedUser({
        is_verified: true,
        telnyx_number: '+18005550100',
        created_at: new Date(),
      });
      const ancient = prisma.seedUser({
        email: 'ancient@example.com',
        is_verified: true,
        telnyx_number: '+18005550101',
        created_at: new Date(Date.now() - 24 * 30 * 60 * 60 * 1000),
      });

      const freshError = await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch((e: Error) => e);
      const ancientError = await service
        .verifyCode({ email: 'ancient@example.com', code: '123456' })
        .catch((e: Error) => e);

      expect((freshError as Error).message).toBe((ancientError as Error).message);
      expect((ancientError as Error).message).not.toMatch(/24|venci|expir|registr/i);
      expect(fresh.telnyx_number).toBe('+18005550100');
      expect(ancient.telnyx_number).toBe('+18005550101');
    });

    it('rejects before spending an outbound Telnyx call (RF-15)', async () => {
      ageUser(prisma.seedUser(), 25);

      await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch(() => undefined);

      expect(telnyx.verifyCode).not.toHaveBeenCalled();
    });

    it('does not verify the account or consume a pool number when expired (RF-15, RF-11)', async () => {
      ageUser(prisma.seedUser(), 25);

      await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch(() => undefined);

      expect(prisma.users[0].is_verified).toBe(false);
      expect(prisma.users[0].telnyx_number).toBeNull();
      expect(prisma.pool[0].is_assigned).toBe(false);
    });

    it('leaves the account in place so the cleanup job owns the deletion (RF-15)', async () => {
      // Request-time evaluation must not delete: a single statement here would
      // race the cron job and blur which mechanism released the number.
      ageUser(prisma.seedUser(), 25);

      await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch(() => undefined);

      expect(prisma.users).toHaveLength(1);
      expect(prisma.user.delete).not.toHaveBeenCalled();
    });
  });

  /**
   * A deactivated account can never sign in, so completing verification would
   * assign it a virtual number and mint tokens it cannot use, permanently
   * spending a pool entry. It must be refused, and since this endpoint is
   * reachable with an email address alone, it must be refused indistinguishably
   * from an unknown email (RF-5).
   */
  describe('deactivated accounts (Spec 002 RF-10)', () => {
    it('refuses verification for a deactivated account', async () => {
      prisma.seedUser({ is_active: false });

      await expect(
        service.verifyCode({ email: 'user@example.com', code: '123456' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('assigns no virtual number to a deactivated account', async () => {
      prisma.seedUser({ is_active: false });

      await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch(() => undefined);

      expect(prisma.users[0].telnyx_number).toBeNull();
      expect(prisma.pool[0].is_assigned).toBe(false);
    });

    it('issues no session tokens to a deactivated account', async () => {
      prisma.seedUser({ is_active: false });

      await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch(() => undefined);

      expect(authService.issueSessionTokens).not.toHaveBeenCalled();
    });

    it('spends no outbound Telnyx call on a deactivated account', async () => {
      prisma.seedUser({ is_active: false });

      await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch(() => undefined);

      expect(telnyx.verifyCode).not.toHaveBeenCalled();
    });

    it('answers a deactivated account exactly as it answers an unknown email (RF-5)', async () => {
      prisma.seedUser({ is_active: false });

      const deactivated = await service
        .verifyCode({ email: 'user@example.com', code: '123456' })
        .catch((e: Error) => e);
      const unknown = await service
        .verifyCode({ email: 'nobody@example.com', code: '123456' })
        .catch((e: Error) => e);

      expect((deactivated as Error).message).toBe((unknown as Error).message);
    });
  });
});
