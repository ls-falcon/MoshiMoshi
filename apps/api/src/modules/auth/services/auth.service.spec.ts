import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

import { AuthService } from './auth.service';
import { AccountLockoutService } from './account-lockout.service';
import { PasswordHasherService } from './password-hasher.service';
import { TokenService } from './token.service';
import { TooManyRequestsException } from '../../../common/exceptions/too-many-requests.exception';
import { PrismaService } from '../../../prisma/prisma.service';

type AccountRow = {
  user_id: number;
  email: string;
  password_hash: string;
  is_active: boolean;
  is_verified: boolean;
  failed_sign_in_attempts: number;
  locked_until: Date | null;
};

function account(overrides: Partial<AccountRow> = {}): AccountRow {
  return {
    user_id: 7,
    email: 'user@example.com',
    password_hash: '$argon2id$v=19$m=65536$stored',
    is_active: true,
    is_verified: true,
    failed_sign_in_attempts: 0,
    locked_until: null,
    ...overrides,
  };
}

type RefreshRow = {
  token_id: number;
  user_id: number;
  token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
  created_at: Date;
};

function refreshRow(overrides: Partial<RefreshRow> = {}): RefreshRow {
  return {
    token_id: 10,
    user_id: 7,
    token_hash: 'hashed-token',
    expires_at: new Date(Date.now() + 60_000),
    revoked_at: null,
    created_at: new Date(),
    ...overrides,
  };
}

describe('AuthService', () => {
  let jwt: { sign: jest.Mock };
  let prisma: {
    user: { findFirst: jest.Mock; update: jest.Mock };
    refreshToken: {
      create: jest.Mock;
      findFirst: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    $transaction: jest.Mock;
  };
  let hasher: { verifyPassword: jest.Mock };
  let tokenService: {
    issueAccessToken: jest.Mock;
    createRefreshToken: jest.Mock;
    hashRefreshToken: jest.Mock;
  };
  let lockout: {
    assertNotLocked: jest.Mock;
    registerFailedAttempt: jest.Mock;
    resetFailedAttempts: jest.Mock;
    isLocked: jest.Mock;
    remainingLockMs: jest.Mock;
  };
  let service: AuthService;

  beforeEach(() => {
    jwt = { sign: jest.fn().mockReturnValue('signed.jwt') };

    prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue(undefined),
      },
      refreshToken: {
        create: jest.fn().mockResolvedValue({ token_id: 42 }),
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue(undefined),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn(async (arg: unknown) => {
        if (typeof arg === 'function') {
          return (arg as (tx: unknown) => Promise<unknown>)(prisma);
        }
        return Promise.all(arg as Array<Promise<unknown>>);
      }),
    };

    hasher = {
      verifyPassword: jest.fn().mockResolvedValue(true),
    };

    tokenService = {
      issueAccessToken: jest.fn().mockReturnValue('access-signed'),
      createRefreshToken: jest
        .fn()
        .mockResolvedValue({ token: 'refresh-opaque', expiresAt: new Date() }),
      hashRefreshToken: jest.fn().mockReturnValue('hashed-token'),
    };

    lockout = {
      assertNotLocked: jest.fn(),
      registerFailedAttempt: jest.fn().mockResolvedValue({
        failed_sign_in_attempts: 1,
        locked_until: null,
      }),
      resetFailedAttempts: jest.fn().mockResolvedValue(undefined),
      isLocked: jest.fn().mockReturnValue(false),
      remainingLockMs: jest.fn().mockReturnValue(0),
    };

    const config = {
      get: jest.fn((key: string) => {
        if (key === 'JWT_SECRET') return 'test-secret-value';
        if (key === 'JWT_ACCESS_TTL') return '900s';
        if (key === 'JWT_REFRESH_TTL') return '604800s';
        return undefined;
      }),
    } as unknown as ConfigService;

    service = new AuthService(
      jwt as unknown as JwtService,
      config,
      prisma as unknown as PrismaService,
      hasher as unknown as PasswordHasherService,
      tokenService as unknown as TokenService,
      lockout as unknown as AccountLockoutService,
    );
  });

  describe('issueSessionTokens (RF-11, Spec 002 RF-1)', () => {
    it('issues an access token and a refresh token', async () => {
      const tokens = await service.issueSessionTokens(account());

      expect(tokens.accessToken).toBe('signed.jwt');
      expect(tokens.refreshToken).toBe('signed.jwt');
    });

    it('signs the access token with a 15 minute lifetime (Spec 002 RF-1)', async () => {
      await service.issueSessionTokens(account());

      const accessCall = jwt.sign.mock.calls[0];
      expect(accessCall[1]).toEqual(expect.objectContaining({ expiresIn: '900s' }));
    });

    it('signs the refresh token with a 7 day lifetime (Spec 002 RF-1)', async () => {
      await service.issueSessionTokens(account());

      const refreshCall = jwt.sign.mock.calls[1];
      expect(refreshCall[1]).toEqual(expect.objectContaining({ expiresIn: '604800s' }));
    });

    it('carries the user id and email in the access token payload', async () => {
      await service.issueSessionTokens(account());

      expect(jwt.sign.mock.calls[0][0]).toEqual(
        expect.objectContaining({ sub: 7, email: 'user@example.com' }),
      );
    });

    it('distinguishes the refresh token from the access token by token type', async () => {
      await service.issueSessionTokens(account());

      const accessPayload = jwt.sign.mock.calls[0][0];
      const refreshPayload = jwt.sign.mock.calls[1][0];
      expect(accessPayload.tokenType).toBe('access');
      expect(refreshPayload.tokenType).toBe('refresh');
    });

    it('never embeds the password hash in either token (RF-2, RF-24)', async () => {
      await service.issueSessionTokens(account());

      const serialised = JSON.stringify(jwt.sign.mock.calls.map((c) => c[0]));
      expect(serialised).not.toContain('argon2');
    });

    it('refuses to sign when JWT_SECRET is not configured', async () => {
      const emptyConfig = {
        get: jest.fn().mockReturnValue(undefined),
      } as unknown as ConfigService;
      const unguarded = new AuthService(
        jwt as unknown as JwtService,
        emptyConfig,
        prisma as unknown as PrismaService,
        hasher as unknown as PasswordHasherService,
        tokenService as unknown as TokenService,
        lockout as unknown as AccountLockoutService,
      );

      await expect(unguarded.issueSessionTokens(account())).rejects.toThrow();
      expect(jwt.sign).not.toHaveBeenCalled();
    });
  });

  /**
   * RF-16 requires credentials to be verified *first*, and only then refusal for
   * an incomplete verification. Checking `is_verified` before the password would
   * turn the 403 into an oracle for whether an email is registered.
   */
  describe('validateCredentials (RF-16)', () => {
    it('returns the account subject for a verified user with the right password', async () => {
      prisma.user.findFirst.mockResolvedValue(account());

      const subject = await service.validateCredentials('user@example.com', 'correct horse');

      expect(subject).toEqual({ user_id: 7, email: 'user@example.com' });
    });

    it('compares the submitted password against the stored hash', async () => {
      prisma.user.findFirst.mockResolvedValue(account());

      await service.validateCredentials('user@example.com', 'correct horse');

      expect(hasher.verifyPassword).toHaveBeenCalledWith(
        'correct horse',
        '$argon2id$v=19$m=65536$stored',
      );
    });

    it('does not issue tokens here, since sign-in issuance belongs to Spec 002', async () => {
      prisma.user.findFirst.mockResolvedValue(account());

      await service.validateCredentials('user@example.com', 'correct horse');

      expect(jwt.sign).not.toHaveBeenCalled();
    });

    it('returns 401 Unauthorized for a wrong password', async () => {
      prisma.user.findFirst.mockResolvedValue(account());
      hasher.verifyPassword.mockResolvedValue(false);

      await expect(
        service.validateCredentials('user@example.com', 'wrong password'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('returns 401 Unauthorized for an unknown email', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(
        service.validateCredentials('nobody@example.com', 'correct horse'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('uses one identical message for both 401 cases, disclosing nothing (RF-16)', async () => {
      prisma.user.findFirst.mockResolvedValue(account());
      hasher.verifyPassword.mockResolvedValue(false);
      const wrongPassword = await service
        .validateCredentials('user@example.com', 'wrong password')
        .catch((e: Error) => e);

      prisma.user.findFirst.mockResolvedValue(null);
      hasher.verifyPassword.mockResolvedValue(false);
      const unknownEmail = await service
        .validateCredentials('nobody@example.com', 'correct horse')
        .catch((e: Error) => e);

      expect(wrongPassword).toBeInstanceOf(UnauthorizedException);
      expect(unknownEmail).toBeInstanceOf(UnauthorizedException);
      expect((wrongPassword as Error).message).toBe((unknownEmail as Error).message);
    });

    it('reports the incomplete verification with 403 for valid credentials (RF-16)', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ is_verified: false }));

      await expect(
        service.validateCredentials('user@example.com', 'correct horse'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('uses the specified Spanish message for the incomplete verification (RF-16, RF-26)', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ is_verified: false }));

      await expect(
        service.validateCredentials('user@example.com', 'correct horse'),
      ).rejects.toThrow('La verificación de número telefónico está incompleta');
    });

    it('answers 401, not 403, when an unverified account has a wrong password (RF-16)', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ is_verified: false }));
      hasher.verifyPassword.mockResolvedValue(false);

      const error = await service
        .validateCredentials('user@example.com', 'wrong password')
        .catch((e: Error) => e);

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect(error).not.toBeInstanceOf(ForbiddenException);
    });

    it('never reveals the verification state when the password is wrong (RF-16, RF-24)', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ is_verified: false }));
      hasher.verifyPassword.mockResolvedValue(false);

      await expect(
        service.validateCredentials('user@example.com', 'wrong password'),
      ).rejects.not.toThrow('La verificación de número telefónico está incompleta');
    });

    it('never leaks the password hash through an error (RF-2, RF-24)', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ is_verified: false }));
      hasher.verifyPassword.mockResolvedValue(false);

      const error = await service
        .validateCredentials('user@example.com', 'wrong password')
        .catch((e: Error) => e);

      expect((error as Error).message).not.toContain('argon2');
    });

    /**
     * Argon2id is deliberately slow, so skipping the comparison for an unknown
     * email would make "no such account" measurably faster than "wrong password"
     * and reintroduce enumeration through response timing.
     */
    it('still performs a password comparison for an unknown email (RF-16)', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await service
        .validateCredentials('nobody@example.com', 'correct horse')
        .catch(() => undefined);

      expect(hasher.verifyPassword).toHaveBeenCalledTimes(1);
    });

    it('compares the unknown email against a well-formed Argon2id hash (RF-16)', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await service
        .validateCredentials('nobody@example.com', 'correct horse')
        .catch(() => undefined);

      const [, hash] = hasher.verifyPassword.mock.calls[0];
      expect(hash).toMatch(/^\$argon2id\$/);
    });
  });

  /**
   * `is_active` is the administrative kill switch, a separate axis from
   * `is_verified`. A suspended account holds a valid password and a verified
   * phone, so neither of the two checks above rejects it and it would otherwise
   * sign in normally.
   *
   * The check sits *after* the password comparison for the same reason RF-16
   * orders things that way: rejecting on `is_active` first would confirm to an
   * unauthenticated caller that an email is registered.
   */
  describe('deactivated accounts (is_active)', () => {
    it('refuses sign-in for a deactivated account with valid credentials', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ is_active: false }));

      await expect(
        service.validateCredentials('user@example.com', 'correct horse'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('reports deactivation in Spanish, not as a credential failure', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ is_active: false }));

      const error = await service
        .validateCredentials('user@example.com', 'correct horse')
        .catch((e: Error) => e);

      expect((error as Error).message).toBe('Tu cuenta está desactivada. Contacta con soporte para reactivarla.');
    });

    it('answers 401, not 403, when a deactivated account has a wrong password', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ is_active: false }));
      hasher.verifyPassword.mockResolvedValue(false);

      const error = await service
        .validateCredentials('user@example.com', 'wrong password')
        .catch((e: Error) => e);

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect(error).not.toBeInstanceOf(ForbiddenException);
    });

    it('never leaks the deactivated state to a caller with the wrong password', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ is_active: false }));
      hasher.verifyPassword.mockResolvedValue(false);

      await expect(
        service.validateCredentials('user@example.com', 'wrong password'),
      ).rejects.not.toThrow('Tu cuenta está desactivada. Contacta con soporte para reactivarla.');
    });

    it('prefers the unverified message when an account is both deactivated and unverified', async () => {
      prisma.user.findFirst.mockResolvedValue(
        account({ is_active: false, is_verified: false }),
      );

      await expect(
        service.validateCredentials('user@example.com', 'correct horse'),
      ).rejects.toThrow('La verificación de número telefónico está incompleta');
    });
  });

  describe('signIn (Task 6: RF-1, RF-8, RF-9, RF-10, RF-13, RF-14)', () => {
    const credentials = { email: 'user@example.com', password: 'correct horse' };

    it('issues an access token and a rotating refresh token for valid credentials', async () => {
      prisma.user.findFirst.mockResolvedValue(account());

      const result = await service.signIn(credentials);

      expect(result.statusCode).toBe(200);
      expect(result.data).toEqual({
        userId: 7,
        accessToken: 'access-signed',
        refreshToken: 'refresh-opaque',
      });
    });

    it('returns the standard API envelope', async () => {
      prisma.user.findFirst.mockResolvedValue(account());

      const result = await service.signIn(credentials);

      expect(result).toEqual(
        expect.objectContaining({
          statusCode: expect.any(Number),
          data: expect.any(Object),
          message: expect.any(String),
        }),
      );
    });

    it('signs the access token for the authenticated subject (RF-1)', async () => {
      prisma.user.findFirst.mockResolvedValue(account());

      await service.signIn(credentials);

      expect(tokenService.issueAccessToken).toHaveBeenCalledWith({
        user_id: 7,
        email: 'user@example.com',
      });
    });

    it('persists the refresh token tagged as a sign-in issuance (RF-1, RF-14)', async () => {
      prisma.user.findFirst.mockResolvedValue(account());

      await service.signIn(credentials);

      expect(tokenService.createRefreshToken).toHaveBeenCalledWith(7, 'sign_in');
    });

    it('resets the failed-attempt counter on a successful sign-in (RF-13)', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ failed_sign_in_attempts: 3 }));

      await service.signIn(credentials);

      expect(lockout.resetFailedAttempts).toHaveBeenCalledWith(7);
    });

    it('returns 401 for a wrong password (RF-8)', async () => {
      prisma.user.findFirst.mockResolvedValue(account());
      hasher.verifyPassword.mockResolvedValue(false);

      await expect(service.signIn(credentials)).rejects.toThrow(UnauthorizedException);
    });

    it('returns 401 for an unknown email (RF-8)', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      hasher.verifyPassword.mockResolvedValue(false);

      await expect(service.signIn(credentials)).rejects.toThrow(UnauthorizedException);
    });

    it('uses one identical message for both credential failures (RF-8)', async () => {
      prisma.user.findFirst.mockResolvedValue(account());
      hasher.verifyPassword.mockResolvedValue(false);
      const wrongPassword = await service.signIn(credentials).catch((e: Error) => e);

      prisma.user.findFirst.mockResolvedValue(null);
      const unknownEmail = await service.signIn(credentials).catch((e: Error) => e);

      expect((wrongPassword as Error).message).toBe((unknownEmail as Error).message);
    });

    it('still hashes a password for an unknown email (RF-8, timing)', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await service.signIn(credentials).catch(() => undefined);

      expect(hasher.verifyPassword).toHaveBeenCalledTimes(1);
    });

    it('records a failed attempt when the password does not match (RF-12)', async () => {
      const user = account();
      prisma.user.findFirst.mockResolvedValue(user);
      hasher.verifyPassword.mockResolvedValue(false);

      await service.signIn(credentials).catch(() => undefined);

      expect(lockout.registerFailedAttempt).toHaveBeenCalledWith(user);
    });

    it('never records a failed attempt for an unknown email (RF-12)', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await service.signIn(credentials).catch(() => undefined);

      expect(lockout.registerFailedAttempt).not.toHaveBeenCalled();
    });

    it('does not issue tokens when the credentials are invalid', async () => {
      prisma.user.findFirst.mockResolvedValue(account());
      hasher.verifyPassword.mockResolvedValue(false);

      await service.signIn(credentials).catch(() => undefined);

      expect(tokenService.issueAccessToken).not.toHaveBeenCalled();
      expect(tokenService.createRefreshToken).not.toHaveBeenCalled();
    });

    it('refuses an unverified account with 403 and the specified message (RF-9)', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ is_verified: false }));

      await expect(service.signIn(credentials)).rejects.toThrow(ForbiddenException);
      await expect(service.signIn(credentials)).rejects.toThrow(
        'La verificación de número telefónico está incompleta',
      );
    });

    it('refuses an inactive account with 403 (RF-10)', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ is_active: false }));

      await expect(service.signIn(credentials)).rejects.toThrow(ForbiddenException);
    });

    it('does not issue tokens for an inactive account (RF-10)', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ is_active: false }));

      await service.signIn(credentials).catch(() => undefined);

      expect(tokenService.createRefreshToken).not.toHaveBeenCalled();
    });

    it('prefers the unverified message when an account is both inactive and unverified', async () => {
      prisma.user.findFirst.mockResolvedValue(
        account({ is_active: false, is_verified: false }),
      );

      await expect(service.signIn(credentials)).rejects.toThrow(
        'La verificación de número telefónico está incompleta',
      );
    });

    it('refuses a locked account with 429 before comparing the password (RF-12)', async () => {
      prisma.user.findFirst.mockResolvedValue(account({ locked_until: new Date(Date.now() + 60_000) }));
      lockout.assertNotLocked.mockImplementation(() => {
        throw new TooManyRequestsException('bloqueada');
      });

      await expect(service.signIn(credentials)).rejects.toThrow(TooManyRequestsException);
      expect(hasher.verifyPassword).not.toHaveBeenCalled();
    });

    it('returns 429 with the lockout message on the failure that reaches the threshold (RF-12)', async () => {
      const user = account({ failed_sign_in_attempts: 4 });
      prisma.user.findFirst.mockResolvedValue(user);
      hasher.verifyPassword.mockResolvedValue(false);
      lockout.registerFailedAttempt.mockResolvedValue({
        failed_sign_in_attempts: 5,
        locked_until: new Date(Date.now() + 900_000),
      });
      lockout.isLocked.mockReturnValue(true);
      lockout.remainingLockMs.mockReturnValue(900_000);

      await expect(service.signIn(credentials)).rejects.toThrow(TooManyRequestsException);
    });

    it('never leaks the password hash through a sign-in error (RF-20)', async () => {
      prisma.user.findFirst.mockResolvedValue(account());
      hasher.verifyPassword.mockResolvedValue(false);

      const error = await service.signIn(credentials).catch((e: Error) => e);

      expect((error as Error).message).not.toContain('argon2');
    });
  });

  describe('refreshSession (Task 7: RF-5, RF-6, RF-7)', () => {
    const presented = { refreshToken: 'presented-token' };

    it('issues a new access token and a new rotating refresh token (RF-5)', async () => {
      prisma.refreshToken.findFirst.mockResolvedValue(refreshRow());
      prisma.user.findFirst.mockResolvedValue(account());

      const result = await service.refreshSession(presented);

      expect(result.statusCode).toBe(200);
      expect(result.data).toEqual({
        userId: 7,
        accessToken: 'access-signed',
        refreshToken: 'refresh-opaque',
      });
    });

    it('looks the presented token up by its hash, never the raw value (RF-2)', async () => {
      prisma.refreshToken.findFirst.mockResolvedValue(refreshRow());
      prisma.user.findFirst.mockResolvedValue(account());

      await service.refreshSession(presented);

      expect(tokenService.hashRefreshToken).toHaveBeenCalledWith('presented-token');
      expect(prisma.refreshToken.findFirst).toHaveBeenCalledWith({
        where: { token_hash: 'hashed-token' },
      });
    });

    it('revokes the presented token and records the timestamp (RF-6)', async () => {
      prisma.refreshToken.findFirst.mockResolvedValue(refreshRow());
      prisma.user.findFirst.mockResolvedValue(account());

      await service.refreshSession(presented);

      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { token_id: 10, revoked_at: null },
          data: { revoked_at: expect.any(Date) },
        }),
      );
    });

    it('creates the replacement token tagged as a rotation (RF-5, RF-14)', async () => {
      prisma.refreshToken.findFirst.mockResolvedValue(refreshRow());
      prisma.user.findFirst.mockResolvedValue(account());

      await service.refreshSession(presented);

      expect(tokenService.createRefreshToken).toHaveBeenCalledWith(7, 'refresh', expect.anything());
    });

    it('rotates inside a database transaction (RF-5, RF-6)', async () => {
      prisma.refreshToken.findFirst.mockResolvedValue(refreshRow());
      prisma.user.findFirst.mockResolvedValue(account());

      await service.refreshSession(presented);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('rejects an unknown token with 401 (RF-5)', async () => {
      prisma.refreshToken.findFirst.mockResolvedValue(null);

      await expect(service.refreshSession(presented)).rejects.toThrow(UnauthorizedException);
      expect(tokenService.createRefreshToken).not.toHaveBeenCalled();
    });

    it('rejects an expired token with 401 (RF-5)', async () => {
      prisma.refreshToken.findFirst.mockResolvedValue(
        refreshRow({ expires_at: new Date(Date.now() - 1) }),
      );

      await expect(service.refreshSession(presented)).rejects.toThrow(UnauthorizedException);
      expect(tokenService.createRefreshToken).not.toHaveBeenCalled();
    });

    it('detects reuse of a revoked token and revokes every session (RF-7)', async () => {
      prisma.refreshToken.findFirst.mockResolvedValue(
        refreshRow({ revoked_at: new Date(Date.now() - 1000) }),
      );

      await expect(service.refreshSession(presented)).rejects.toThrow(UnauthorizedException);
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { user_id: 7, revoked_at: null },
        data: { revoked_at: expect.any(Date) },
      });
      expect(tokenService.createRefreshToken).not.toHaveBeenCalled();
    });

    it('does not mint a token when reuse is detected (RF-7)', async () => {
      prisma.refreshToken.findFirst.mockResolvedValue(
        refreshRow({ revoked_at: new Date(Date.now() - 1000) }),
      );

      await service.refreshSession(presented).catch(() => undefined);

      expect(tokenService.issueAccessToken).not.toHaveBeenCalled();
    });

    it('revokes every session when a concurrent rotation already consumed the token (RF-7)', async () => {
      prisma.refreshToken.findFirst.mockResolvedValue(refreshRow());
      prisma.user.findFirst.mockResolvedValue(account());
      prisma.refreshToken.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(service.refreshSession(presented)).rejects.toThrow(UnauthorizedException);
      expect(prisma.refreshToken.updateMany).toHaveBeenLastCalledWith({
        where: { user_id: 7, revoked_at: null },
        data: { revoked_at: expect.any(Date) },
      });
    });

    it('refuses to renew for a deactivated account (RF-10)', async () => {
      prisma.refreshToken.findFirst.mockResolvedValue(refreshRow());
      prisma.user.findFirst.mockResolvedValue(account({ is_active: false }));

      await expect(service.refreshSession(presented)).rejects.toThrow(UnauthorizedException);
      expect(tokenService.createRefreshToken).not.toHaveBeenCalled();
    });

    it('rejects a refresh token whose account no longer exists (RF-5)', async () => {
      prisma.refreshToken.findFirst.mockResolvedValue(refreshRow());
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(service.refreshSession(presented)).rejects.toThrow(UnauthorizedException);
    });

    it('uses a uniform message that discloses no internal detail (RF-4)', async () => {
      prisma.refreshToken.findFirst.mockResolvedValue(null);

      const error = await service.refreshSession(presented).catch((e: Error) => e);

      expect((error as Error).message).not.toContain('hashed-token');
    });
  });

  describe('signOut (Task 8: RF-11)', () => {
    const presented = { refreshToken: 'presented-token' };

    it('revokes the presented refresh token and records the timestamp (RF-11)', async () => {
      await service.signOut(presented);

      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { token_hash: 'hashed-token', revoked_at: null },
        data: { revoked_at: expect.any(Date) },
      });
    });

    it('returns the standard success envelope', async () => {
      const result = await service.signOut(presented);

      expect(result).toEqual(
        expect.objectContaining({ statusCode: 200, message: expect.any(String) }),
      );
    });

    it('returns a Spanish confirmation message', async () => {
      const result = await service.signOut(presented);

      expect(result.message).toMatch(/sesión/i);
    });

    it('never echoes the raw refresh token back to the client (RF-20)', async () => {
      const result = await service.signOut(presented);

      expect(JSON.stringify(result)).not.toContain('presented-token');
    });

    it('is idempotent when the token is unknown, without throwing', async () => {
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.signOut(presented)).resolves.toBeDefined();
    });

    it('hashes the presented token before the lookup (RF-2)', async () => {
      await service.signOut(presented);

      expect(tokenService.hashRefreshToken).toHaveBeenCalledWith('presented-token');
    });
  });
});
