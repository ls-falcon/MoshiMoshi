import { BadRequestException } from '@nestjs/common';

import { TooManyRequestsException } from '../../../common/exceptions/too-many-requests.exception';
import { RegistrationService } from './registration.service';
import { PasswordHasherService } from './password-hasher.service';
import { TokenService } from './token.service';
import { VirtualNumberService } from '../../telephony/services/virtual-number.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { RegisterUserDto } from '../dto/register-user.dto';

/**
 * Drives RegistrationService against an in-memory stand-in for Prisma so the
 * assertions cover the service's own branching rather than Postgres behaviour.
 * The one thing a fake cannot prove is that the unique constraints hold, which
 * is what the Prisma migration is for.
 *
 * Rewritten 2026-10-05 when SMS verification was removed. Registration now
 * completes the account in one step: it provisions the virtual number and issues
 * the session tokens itself, so the previously separate verification step no
 * longer exists to test.
 */

type UserRow = {
  user_id: number;
  email: string;
  first_name: string;
  last_name: string;
  destination_personal_number: string;
  password_hash: string;
  telnyx_number: string | null;
  is_active: boolean;
  is_verified: boolean;
  created_at: Date;
};

const PHONE = '+51999999999';
const IP = '203.0.113.9';

function matchesWhere(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  if (where.OR) {
    return (where.OR as Array<Record<string, unknown>>).some((clause) =>
      matchesWhere(row, clause),
    );
  }
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

function makeUser(overrides: Partial<UserRow> = {}): UserRow {
  return {
    user_id: 1,
    email: 'user@example.com',
    first_name: 'Ana',
    last_name: 'Quispe',
    destination_personal_number: PHONE,
    password_hash: '$argon2id$hash',
    telnyx_number: null,
    is_active: true,
    is_verified: true,
    created_at: new Date(),
    ...overrides,
  };
}

function dto(overrides: Partial<RegisterUserDto> = {}): RegisterUserDto {
  return {
    email: 'user@example.com',
    firstName: 'Ana',
    lastName: 'Quispe',
    password: 'correct horse battery',
    countryCode: 'PE',
    telephoneNumber: PHONE,
    ...overrides,
  } as RegisterUserDto;
}

function harness() {
  const users: UserRow[] = [];
  let nextId = 1;

  const prisma: {
    user: {
      findFirst: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      delete: jest.Mock;
    };
    $transaction: jest.Mock;
  } = {
    user: {
      findFirst: jest.fn(async (args: { where: Record<string, unknown> }) => {
        const found = users.find((user) => matchesWhere(user, args.where));
        return found ? { ...found } : null;
      }),
      create: jest.fn(async (args: { data: Record<string, unknown> }) => {
        const email = args.data.email as string;
        const phone = args.data.destination_personal_number as string;
        if (
          users.some((user) => user.email === email) ||
          users.some((user) => user.destination_personal_number === phone)
        ) {
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }
        const row = makeUser({
          user_id: nextId++,
          ...(args.data as Partial<UserRow>),
        });
        users.push(row);
        return row;
      }),
      update: jest.fn(async (args: { where: { user_id: number }; data: Partial<UserRow> }) => {
        const user = users.find((candidate) => candidate.user_id === args.where.user_id);
        if (!user) throw new Error('user not found');
        Object.assign(user, args.data);
        return user;
      }),
      delete: jest.fn(async () => ({ ...users[0] })),
    },
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  };

  const passwordHasher = { hashPassword: jest.fn().mockResolvedValue('$argon2id$hashed') };
  const virtualNumbers = {
    assignVirtualNumberToUser: jest.fn().mockResolvedValue('+18005550100'),
  };
  const tokenService = {
    issueAccessToken: jest.fn().mockReturnValue('access-token'),
    createRefreshToken: jest
      .fn()
      .mockResolvedValue({ token: 'refresh-token', expiresAt: new Date() }),
  };

  const limiter = { consume: jest.fn() };

  const service = new RegistrationService(
    prisma as unknown as PrismaService,
    passwordHasher as unknown as PasswordHasherService,
    tokenService as unknown as TokenService,
    virtualNumbers as unknown as VirtualNumberService,
    limiter as never,
  );

  return { service, users, prisma, virtualNumbers, tokenService, passwordHasher, limiter };
}

describe('RegistrationService (SMS verification removed 2026-10-05)', () => {
  describe('single-step registration', () => {
    it('creates the account, provisions the number, and issues a persisted session', async () => {
      const { service, users, virtualNumbers, tokenService } = harness();

      const result = await service.register(dto(), IP);

      expect(result.statusCode).toBe(201);
      expect(result.data).toEqual({
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        user: {
          userId: 1,
          email: 'user@example.com',
          firstName: 'Ana',
          lastName: 'Quispe',
          telnyxNumber: '+18005550100',
          isVerified: true,
        },
      });
      expect(users).toHaveLength(1);
      expect(virtualNumbers.assignVirtualNumberToUser).toHaveBeenCalledWith(
        1,
        expect.anything(),
      );
      expect(tokenService.issueAccessToken).toHaveBeenCalledWith({
        user_id: 1,
        email: 'user@example.com',
      });
      // The refresh token must exist in the database, or the first renewal after
      // the access token expires is answered with a 401 (Spec 002 RF-5).
      expect(tokenService.createRefreshToken).toHaveBeenCalledWith(1, 'registration');
    });

    it('marks the account verified immediately (the column is kept, always true)', async () => {
      const { service, users } = harness();

      await service.register(dto(), IP);

      expect(users[0].is_verified).toBe(true);
    });

    it('stores the hashed password, never the plaintext', async () => {
      const { service, users, passwordHasher } = harness();

      await service.register(dto({ password: 'plaintext-secret' }), IP);

      expect(passwordHasher.hashPassword).toHaveBeenCalledWith('plaintext-secret');
      expect(users[0].password_hash).toBe('$argon2id$hashed');
      expect(JSON.stringify(users[0])).not.toContain('plaintext-secret');
    });

    it('persists the first and last name (Spec 011 RF-2)', async () => {
      const { service, users } = harness();

      const result = await service.register(
        dto({ firstName: 'María José', lastName: 'Quispe Ñaña' }),
        IP,
      );

      expect(users[0].first_name).toBe('María José');
      expect(users[0].last_name).toBe('Quispe Ñaña');
      expect(result.data?.user.firstName).toBe('María José');
      expect(result.data?.user.lastName).toBe('Quispe Ñaña');
    });

    it('returns a Spanish confirmation', async () => {
      const { service } = harness();

      const result = await service.register(dto(), IP);

      expect(result.message).toBe('Tu cuenta fue creada correctamente.');
    });

    it('reports an exhausted number pool as a Spanish 400 (Spec 004 contract)', async () => {
      const { service, virtualNumbers } = harness();
      const { ServiceUnavailableException } = await import('@nestjs/common');
      virtualNumbers.assignVirtualNumberToUser.mockRejectedValue(
        new ServiceUnavailableException('no numbers'),
      );

      await expect(service.register(dto(), IP)).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('duplicate handling (RF-5: both credentials are generic)', () => {
    it('answers generically when the EMAIL is already registered', async () => {
      const { service, users, virtualNumbers } = harness();
      users.push(makeUser({ user_id: 9, email: 'taken@example.com' }));

      const result = await service.register(
        dto({ email: 'taken@example.com', telephoneNumber: '+51988888888' }),
        IP,
      );

      // No tokens, no new user, no confirmation that the address exists.
      expect(result.statusCode).toBe(201);
      expect(result.data).toBeNull();
      expect(result.message).toBe(
        'Si la información es válida, tu cuenta fue creada correctamente.',
      );
      expect(users).toHaveLength(1);
      expect(virtualNumbers.assignVirtualNumberToUser).not.toHaveBeenCalled();
    });

    it('answers generically when the PHONE is already registered', async () => {
      const { service, users } = harness();
      users.push(makeUser({ user_id: 9, destination_personal_number: PHONE }));

      const result = await service.register(dto({ email: 'fresh@example.com' }), IP);

      // The same acknowledgement as a taken email: the response cannot be used
      // to learn whether a number is registered.
      expect(result.data).toBeNull();
      expect(result.message).toBe(
        'Si la información es válida, tu cuenta fue creada correctamente.',
      );
      expect(users).toHaveLength(1);
    });

    it('does not overwrite an existing account on a duplicate', async () => {
      const { service, users } = harness();
      // A different phone, so only the email collides.
      users.push(makeUser({ user_id: 9, email: 'taken@example.com' }));

      await service.register(dto({ email: 'taken@example.com', telephoneNumber: '+51988888888' }), IP);

      expect(users).toHaveLength(1);
      expect(users[0].user_id).toBe(9);
    });

    it('answers generically when both email and phone collide', async () => {
      const { service, users } = harness();
      users.push(makeUser({ user_id: 9, email: 'taken@example.com' }));

      const result = await service.register(dto({ email: 'taken@example.com' }), IP);

      expect(result.data).toBeNull();
      expect(users).toHaveLength(1);
    });

    it('treats a racing insert as the same generic acknowledgement', async () => {
      const { service, prisma } = harness();
      // Simulates a concurrent request winning the unique index between the
      // lookup above and the insert.
      prisma.user.findFirst.mockResolvedValueOnce(null as never);
      prisma.user.create.mockRejectedValueOnce(
        Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
      );

      const result = await service.register(dto(), IP);

      expect(result.data).toBeNull();
      expect(result.message).toBe(
        'Si la información es válida, tu cuenta fue creada correctamente.',
      );
    });
  });

  describe('abuse protection (added with the verification removal)', () => {
    it('consumes the rate limiter with the caller IP', async () => {
      const { service, limiter } = harness();

      await service.register(dto(), IP);

      expect(limiter.consume).toHaveBeenCalledWith(IP);
    });

    it('surfaces the throttle as a 429 before any work is done', async () => {
      const { service, prisma, limiter } = harness();
      limiter.consume.mockImplementation(() => {
        throw new TooManyRequestsException('demasiados');
      });

      await expect(service.register(dto(), IP)).rejects.toBeInstanceOf(
        TooManyRequestsException,
      );
      // Nothing was created, so a throttled caller cannot drain the pool.
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('falls back to a shared bucket when the IP is unknown', async () => {
      const { service, limiter } = harness();

      await service.register(dto(), '');

      expect(limiter.consume).toHaveBeenCalledWith('unknown');
    });
  });
});
