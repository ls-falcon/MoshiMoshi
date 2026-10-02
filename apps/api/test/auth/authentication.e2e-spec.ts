// Must be imported before AppModule: it seeds JWT_SECRET so ConfigModule sees it.
import '../support/test-env';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { createHash } from 'crypto';
import * as request from 'supertest';

import { AppModule } from '../../src/app.module';
import { VALIDATION_PIPE_OPTIONS } from '../../src/common/validation-pipe.options';
import { PrismaService } from '../../src/prisma/prisma.service';
import { TelnyxVerifyService } from '../../src/modules/telephony/services/telnyx-verify.service';
import type {
  TelnyxVerifyCodeResult,
  TelnyxSendVerificationResult,
} from '../../src/modules/telephony/services/telnyx-verify.service';
import { InMemoryPrisma } from '../support/in-memory-prisma';

/**
 * Spec 002 integration suite (RF-1 through RF-22).
 *
 * Drives the real HTTP stack — `AppModule`, the global `ValidationPipe`,
 * `AuthController`, and every service — over `supertest`, which is the layer the
 * service unit tests never touch: routing, DTO validation, and the mapping of
 * domain rejections to 200/401/403/429.
 *
 * Only the two external boundaries are replaced: PostgreSQL by `InMemoryPrisma`
 * (now including a `refreshToken` delegate) and the Telnyx Verify API by a stub.
 * The passwords are real Argon2id hashes, computed with cheaper parameters so the
 * lockout progression stays fast; `argon2.verify` reads its parameters from the
 * encoded hash, so the verification path is genuine.
 */

const LOGIN = '/auth/login';
const REFRESH = '/auth/refresh';
const LOGOUT = '/auth/logout';

const PASSWORD = 'correct horse battery';

const INVALID_CREDENTIALS = 'Las credenciales son incorrectas.';
const INVALID_REFRESH_TOKEN = 'El token de actualización es inválido o expiró.';
const UNVERIFIED = 'La verificación de número telefónico está incompleta';
const INACTIVE = 'Tu cuenta está desactivada. Contacta con soporte para reactivarla.';
const SIGN_OUT_SUCCESS = 'Sesión cerrada correctamente.';

class FakeTelnyxVerify {
  async sendVerificationCode(): Promise<TelnyxSendVerificationResult> {
    return { verificationId: 'vrf_auth_e2e', status: 'pending' };
  }

  async verifyCode(): Promise<TelnyxVerifyCodeResult> {
    return { status: 'accepted', outcome: 'accepted' };
  }
}

/** Reads a JWT payload without a crypto dependency; the signature is not the point here. */
function decodeJwtPayload(token: string): Record<string, unknown> {
  const segment = token.split('.')[1];
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as Record<string, unknown>;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

describe('Spec 002 authentication (e2e)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await argon2.hash(PASSWORD, {
      type: argon2.argon2id,
      memoryCost: 4096,
      timeCost: 2,
      parallelism: 1,
    });
  });

  beforeEach(async () => {
    prisma = new InMemoryPrisma();

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(TelnyxVerifyService)
      .useValue(new FakeTelnyxVerify())
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  function login(email: string, password: string) {
    return request(app.getHttpServer()).post(LOGIN).send({ email, password });
  }

  function refresh(refreshToken: string) {
    return request(app.getHttpServer()).post(REFRESH).send({ refreshToken });
  }

  function logout(refreshToken: string) {
    return request(app.getHttpServer()).post(LOGOUT).send({ refreshToken });
  }

  function seedVerifiedUser(overrides: Record<string, unknown> = {}) {
    return prisma.seedUser({
      email: 'user@example.com',
      password_hash: passwordHash,
      is_verified: true,
      is_active: true,
      telnyx_number: '+18005550100',
      ...overrides,
    });
  }

  function findRefreshRow(token: string) {
    return prisma.refreshTokens.find((row) => row.token_hash === sha256(token));
  }

  describe('sign-in (RF-1, RF-2, RF-8, RF-9, RF-10, RF-13)', () => {
    it('issues a 15-minute access token and a stored-hash 7-day refresh token (RF-1, RF-2)', async () => {
      const user = seedVerifiedUser();

      const response = await login('user@example.com', PASSWORD);

      expect(response.status).toBe(200);
      expect(response.body.statusCode).toBe(200);
      expect(response.body.message).toBe('Inicio de sesión exitoso.');

      const { accessToken, refreshToken } = response.body.data;
      expect(typeof accessToken).toBe('string');
      expect(typeof refreshToken).toBe('string');

      // RF-1: access token is a 15-minute JWT carrying only the subject claims.
      const payload = decodeJwtPayload(accessToken);
      expect(payload).toMatchObject({
        sub: user.user_id,
        email: 'user@example.com',
        tokenType: 'access',
      });
      expect((payload.exp as number) - (payload.iat as number)).toBe(900);

      // RF-1/RF-2: refresh token is opaque 256-bit hex, and only its hash is stored.
      expect(refreshToken).toMatch(/^[0-9a-f]{64}$/);
      expect(prisma.refreshTokens).toHaveLength(1);
      const row = prisma.refreshTokens[0];
      expect(row).toMatchObject({ user_id: user.user_id, revoked_at: null });
      expect(row.token_hash).toBe(sha256(refreshToken));
      expect(row.token_hash).not.toBe(refreshToken);
      expect(
        Math.abs(row.expires_at.getTime() - row.created_at.getTime() - 7 * 24 * 60 * 60 * 1000),
      ).toBeLessThan(5000);

      // RF-20: no password or hash material crosses the wire.
      expect(JSON.stringify(response.body)).not.toContain(PASSWORD);
      expect(JSON.stringify(response.body)).not.toContain('argon2');
    });

    it('answers a wrong password and an unknown email with the same generic 401 (RF-8)', async () => {
      seedVerifiedUser({ email: 'known@example.com' });

      const wrongPassword = await login('known@example.com', 'not-the-password');
      const unknownEmail = await login('ghost@example.com', PASSWORD);

      expect(wrongPassword.status).toBe(401);
      expect(unknownEmail.status).toBe(401);
      expect(wrongPassword.body.message).toBe(INVALID_CREDENTIALS);
      expect(unknownEmail.body.message).toBe(INVALID_CREDENTIALS);

      // The wrong password is recorded against the real account; the unknown
      // email has no account to increment (RF-12 applies to accounts only).
      expect(prisma.users.find((u) => u.email === 'known@example.com')?.failed_sign_in_attempts).toBe(
        1,
      );
      expect(prisma.refreshTokens).toHaveLength(0);
    });

    it('rejects an unverified account with the phone-verification message (RF-9)', async () => {
      seedVerifiedUser({ is_verified: false });

      const response = await login('user@example.com', PASSWORD);

      expect(response.status).toBe(403);
      expect(response.body.message).toBe(UNVERIFIED);
      expect(prisma.refreshTokens).toHaveLength(0);
    });

    it('rejects a deactivated account only after the password matched (RF-10)', async () => {
      seedVerifiedUser({ is_active: false });

      const response = await login('user@example.com', PASSWORD);

      expect(response.status).toBe(403);
      expect(response.body.message).toBe(INACTIVE);
      expect(prisma.refreshTokens).toHaveLength(0);
    });

    it('resets the failure counter on a successful sign-in (RF-13)', async () => {
      const user = seedVerifiedUser({ failed_sign_in_attempts: 3 });

      const response = await login('user@example.com', PASSWORD);

      expect(response.status).toBe(200);
      expect(user.failed_sign_in_attempts).toBe(0);
      expect(user.locked_until).toBeNull();
    });
  });

  describe('account lockout (RF-12)', () => {
    it('locks the account on the 5th consecutive failure with a 429 Spanish countdown (RF-12)', async () => {
      const user = seedVerifiedUser();

      for (let attempt = 1; attempt <= 4; attempt += 1) {
        const failed = await login('user@example.com', 'wrong-password');
        expect(failed.status).toBe(401);
      }

      const fifth = await login('user@example.com', 'wrong-password');

      expect(fifth.status).toBe(429);
      expect(fifth.body.message).toMatch(/bloqueada temporalmente/i);
      expect(fifth.body.message).toMatch(/15 minutos/);
      expect(user.failed_sign_in_attempts).toBe(5);
      expect(user.locked_until).toBeInstanceOf(Date);
      expect(user.locked_until!.getTime()).toBeGreaterThan(Date.now());

      // The lock gate runs before the password is verified, so the correct
      // password is refused too and no token is ever minted.
      const withCorrectPassword = await login('user@example.com', PASSWORD);
      expect(withCorrectPassword.status).toBe(429);
      expect(prisma.refreshTokens).toHaveLength(0);
    });

    it('refuses any attempt while the lock is live without touching the counter (RF-12)', async () => {
      const user = seedVerifiedUser({
        failed_sign_in_attempts: 5,
        locked_until: new Date(Date.now() + 10 * 60 * 1000),
      });

      const response = await login('user@example.com', PASSWORD);

      expect(response.status).toBe(429);
      expect(response.body.message).toMatch(/bloqueada temporalmente/i);
      expect(user.failed_sign_in_attempts).toBe(5);
      expect(prisma.refreshTokens).toHaveLength(0);
    });
  });

  describe('refresh rotation and reuse detection (RF-5, RF-6, RF-7)', () => {
    it('rotates the pair and revokes the presented token with a timestamp (RF-5, RF-6)', async () => {
      seedVerifiedUser();
      const first = await login('user@example.com', PASSWORD);
      const firstRefresh = first.body.data.refreshToken as string;

      const renewed = await refresh(firstRefresh);

      expect(renewed.status).toBe(200);
      expect(renewed.body.message).toBe('Sesión renovada correctamente.');
      const secondRefresh = renewed.body.data.refreshToken as string;
      expect(secondRefresh).not.toBe(firstRefresh);
      expect(typeof renewed.body.data.accessToken).toBe('string');

      // RF-6: the presented row is revoked; the replacement is live.
      const oldRow = findRefreshRow(firstRefresh);
      expect(oldRow?.revoked_at).toBeInstanceOf(Date);
      expect(findRefreshRow(secondRefresh)?.revoked_at).toBeNull();
      expect(prisma.refreshTokens).toHaveLength(2);
    });

    it('detects a replayed token and revokes every account session (RF-7)', async () => {
      seedVerifiedUser();
      const first = await login('user@example.com', PASSWORD);
      const firstRefresh = first.body.data.refreshToken as string;
      const renewed = await refresh(firstRefresh);
      const secondRefresh = renewed.body.data.refreshToken as string;

      const replay = await refresh(firstRefresh);

      expect(replay.status).toBe(401);
      expect(replay.body.message).toBe(INVALID_REFRESH_TOKEN);
      // Reuse revokes ALL sessions, so even the freshly rotated token dies.
      expect(prisma.refreshTokens.every((row) => row.revoked_at instanceof Date)).toBe(true);

      const afterReplay = await refresh(secondRefresh);
      expect(afterReplay.status).toBe(401);
      // No replacement token was minted by the replay attempt.
      expect(prisma.refreshTokens).toHaveLength(2);
    });

    it('rejects an unknown refresh token with the uniform 401 (RF-4)', async () => {
      const response = await refresh('f'.repeat(64));

      expect(response.status).toBe(401);
      expect(response.body.message).toBe(INVALID_REFRESH_TOKEN);
    });

    it('rejects an expired refresh token with the uniform 401 (RF-5)', async () => {
      seedVerifiedUser();
      const session = await login('user@example.com', PASSWORD);
      const token = session.body.data.refreshToken as string;
      findRefreshRow(token)!.expires_at = new Date(Date.now() - 1000);

      const response = await refresh(token);

      expect(response.status).toBe(401);
      expect(response.body.message).toBe(INVALID_REFRESH_TOKEN);
    });

    it('revokes every session when the account is deactivated at renewal (RF-10)', async () => {
      const user = seedVerifiedUser();
      const session = await login('user@example.com', PASSWORD);
      const token = session.body.data.refreshToken as string;
      user.is_active = false;

      const response = await refresh(token);

      expect(response.status).toBe(401);
      expect(prisma.refreshTokens.every((row) => row.revoked_at instanceof Date)).toBe(true);
    });
  });

  describe('sign-out (RF-11)', () => {
    it('revokes the presented token, refuses renewal, and is idempotent (RF-11)', async () => {
      seedVerifiedUser();
      const session = await login('user@example.com', PASSWORD);
      const token = session.body.data.refreshToken as string;

      const signedOut = await logout(token);

      expect(signedOut.status).toBe(200);
      expect(signedOut.body).toEqual({
        statusCode: 200,
        data: null,
        message: SIGN_OUT_SUCCESS,
      });
      expect(findRefreshRow(token)?.revoked_at).toBeInstanceOf(Date);
      expect(JSON.stringify(signedOut.body)).not.toContain(token);

      const afterSignOut = await refresh(token);
      expect(afterSignOut.status).toBe(401);

      // A second sign-out with the same token is a harmless no-op.
      const again = await logout(token);
      expect(again.status).toBe(200);
      expect(again.body.data).toBeNull();
    });
  });

  describe('input validation through the global ValidationPipe (RF-21)', () => {
    it('rejects a malformed sign-in payload with Spanish messages', async () => {
      const response = await login('not-an-email', '');

      expect(response.status).toBe(400);
      expect(JSON.stringify(response.body.message)).toContain(
        'El correo electrónico debe tener un formato válido',
      );
      expect(JSON.stringify(response.body.message)).toContain('La contraseña es requerida');
    });

    it('rejects a missing or non-string refresh token', async () => {
      const missing = await refresh('');
      const wrongType = await request(app.getHttpServer())
        .post(REFRESH)
        .send({ refreshToken: 12345 });

      expect(missing.status).toBe(400);
      expect(wrongType.status).toBe(400);
    });
  });
});
