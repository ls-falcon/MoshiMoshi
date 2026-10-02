// Must be imported before AppModule: it seeds JWT_SECRET so ConfigModule sees it.
import '../support/test-env';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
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
 * Spec 001 integration suite (RF-1 through RF-26).
 *
 * This exercises the real HTTP stack — `AppModule`, the global `ValidationPipe`,
 * `AuthController`, and the real services — over `supertest`, which is the layer
 * the unit tests never touch: routing, DTO transformation (notably national-format
 * E.164 normalization), and exception-to-status mapping (400/429).
 *
 * Only the two external boundaries are replaced:
 *   - PostgreSQL, by `InMemoryPrisma`, so the suite is hermetic and needs no
 *     running database.
 *   - The Telnyx Verify API, by `FakeTelnyxVerify`, which is what the completion
 *     criteria mean by "Telnyx Verify API mocked/stubbed" (RF-24: no real key is
 *     ever loaded).
 *
 * The happy path is register -> SMS dispatch -> code verify -> virtual number
 * assignment -> session tokens, in one flow.
 */

const REGISTER = '/auth/register';
const VERIFY_PHONE = '/auth/verify-phone';
const RESEND_CODE = '/auth/resend-code';

const PHONE_NATIONAL = '999999999';
const PHONE_E164 = '+51999999999';
const POOL_NUMBER = '+18005550100';
const PASSWORD = 'correct horse battery';

const ACKNOWLEDGEMENT =
  'Si la información es válida, recibirás un código de verificación por SMS.';
const INVALID_CODE = 'El código de verificación es incorrecto. Inténtalo de nuevo.';

class FakeTelnyxVerify {
  sentTo: string[] = [];
  verifyCalls: Array<{ phoneNumber: string; code: string }> = [];
  sendError: Error | null = null;
  verifyResult: TelnyxVerifyCodeResult = { status: 'accepted', outcome: 'accepted' };

  async sendVerificationCode(phoneNumber: string): Promise<TelnyxSendVerificationResult> {
    this.sentTo.push(phoneNumber);
    if (this.sendError) throw this.sendError;
    return { verificationId: 'vrf_e2e', status: 'pending' };
  }

  async verifyCode(phoneNumber: string, code: string): Promise<TelnyxVerifyCodeResult> {
    this.verifyCalls.push({ phoneNumber, code });
    return this.verifyResult;
  }
}

/** Reads a JWT payload without a crypto dependency; the signature is not the point here. */
function decodeJwtPayload(token: string): Record<string, unknown> {
  const segment = token.split('.')[1];
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as Record<string, unknown>;
}

describe('Spec 001 registration and verification (e2e)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let telnyx: FakeTelnyxVerify;

  beforeEach(async () => {
    prisma = new InMemoryPrisma();
    telnyx = new FakeTelnyxVerify();
    prisma.addPoolNumber(POOL_NUMBER);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(TelnyxVerifyService)
      .useValue(telnyx)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  function register(body: Record<string, unknown>) {
    return request(app.getHttpServer()).post(REGISTER).send(body);
  }

  function verifyPhone(body: Record<string, unknown>) {
    return request(app.getHttpServer()).post(VERIFY_PHONE).send(body);
  }

  function resendCode(body: Record<string, unknown>) {
    return request(app.getHttpServer()).post(RESEND_CODE).send(body);
  }

  describe('happy path: register -> SMS -> verify -> number -> tokens', () => {
    it('walks the full flow and issues a session (RF-1, RF-7, RF-11, RF-22)', async () => {
      const registration = await register({
        email: 'happy@example.com',
        password: PASSWORD,
        countryCode: 'PE',
        telephoneNumber: PHONE_NATIONAL,
      });

      expect(registration.status).toBe(201);
      expect(registration.body).toEqual({
        statusCode: 201,
        data: { email: 'happy@example.com' },
        message: ACKNOWLEDGEMENT,
      });

      // RF-1: the account exists, unverified, holding only a hash (RF-2).
      expect(prisma.users).toHaveLength(1);
      expect(prisma.users[0].is_verified).toBe(false);
      expect(prisma.users[0].password_hash).not.toContain(PASSWORD);

      // RF-7/RF-8: the SMS went to the normalized number and was logged.
      expect(telnyx.sentTo).toEqual([PHONE_E164]);
      expect(prisma.logs).toHaveLength(1);
      expect(prisma.logs[0]).toMatchObject({ status: 'pending', channel: 'SMS' });

      const verification = await verifyPhone({ email: 'happy@example.com', code: '123456' });

      expect(verification.status).toBe(200);
      expect(verification.body.data.user).toMatchObject({
        email: 'happy@example.com',
        telnyxNumber: POOL_NUMBER,
        isVerified: true,
      });

      // RF-11: the account is verified, the number is claimed, tokens are present.
      expect(prisma.users[0].is_verified).toBe(true);
      expect(prisma.users[0].telnyx_number).toBe(POOL_NUMBER);
      expect(prisma.pool[0].is_assigned).toBe(true);

      const { accessToken, refreshToken } = verification.body.data;
      expect(typeof accessToken).toBe('string');
      expect(typeof refreshToken).toBe('string');
      expect(decodeJwtPayload(accessToken)).toMatchObject({
        sub: prisma.users[0].user_id,
        email: 'happy@example.com',
        tokenType: 'access',
      });
      expect(decodeJwtPayload(refreshToken)).toMatchObject({ tokenType: 'refresh' });

      // RF-18: the pending session is completed.
      expect(prisma.logs.every((log) => log.status === 'completed')).toBe(true);

      // RF-2/RF-24: the response never carries the hash.
      expect(JSON.stringify(verification.body)).not.toContain('argon2');
    });

    it('marks every pending session completed on success (RF-18)', async () => {
      const user = prisma.seedUser({ email: 'sessions@example.com' });
      prisma.seedLog(user.user_id, 'pending');
      prisma.seedLog(user.user_id, 'pending');

      await verifyPhone({ email: 'sessions@example.com', code: '123456' });

      expect(prisma.logs.every((log) => log.status === 'completed')).toBe(true);
    });
  });

  describe('E.164 normalization at the HTTP boundary (RF-3, RF-4)', () => {
    it('normalizes a national-format number before storage and dispatch (RF-3)', async () => {
      await register({
        email: 'national@example.com',
        password: PASSWORD,
        countryCode: 'PE',
        telephoneNumber: PHONE_NATIONAL,
      });

      expect(prisma.users[0].destination_personal_number).toBe(PHONE_E164);
      expect(telnyx.sentTo).toEqual([PHONE_E164]);
    });

    it('normalizes a formatted international number (RF-3)', async () => {
      await register({
        email: 'formatted@example.com',
        password: PASSWORD,
        telephoneNumber: '+51 999 999 999',
      });

      expect(prisma.users[0].destination_personal_number).toBe(PHONE_E164);
    });

    it('rejects a number that cannot be parsed as E.164 with a Spanish error (RF-4, RF-26)', async () => {
      const response = await register({
        email: 'badphone@example.com',
        password: PASSWORD,
        telephoneNumber: '+',
      });

      expect(response.status).toBe(400);
      expect(response.body.message).toContain('El número telefónico es inválido');
      expect(prisma.users).toHaveLength(0);
    });
  });

  describe('input validation through the global ValidationPipe (RF-1, RF-4, RF-26)', () => {
    it('rejects a malformed email with a Spanish message', async () => {
      const response = await register({
        email: 'not-an-email',
        password: PASSWORD,
        telephoneNumber: PHONE_NATIONAL,
      });

      expect(response.status).toBe(400);
      expect(response.body.message).toContain(
        'El correo electrónico debe tener un formato válido',
      );
    });

    it('rejects a password shorter than 8 characters', async () => {
      const response = await register({
        email: 'short@example.com',
        password: 'short',
        telephoneNumber: PHONE_NATIONAL,
      });

      expect(response.status).toBe(400);
      expect(response.body.message).toContain('La contraseña debe tener al menos 8 caracteres');
    });

    it('rejects an undeclared property instead of silently dropping it', async () => {
      const response = await register({
        email: 'extra@example.com',
        password: PASSWORD,
        telephoneNumber: PHONE_NATIONAL,
        isVerified: true,
      });

      expect(response.status).toBe(400);
    });

    it('rejects a verification code that is not six digits', async () => {
      const response = await verifyPhone({ email: 'who@example.com', code: '12ab' });

      expect(response.status).toBe(400);
      expect(response.body.message).toContain('El código de verificación debe tener 6 dígitos');
    });
  });

  describe('anti-enumeration (RF-5)', () => {
    it('answers a registered verified email exactly as a brand new one', async () => {
      prisma.seedUser({
        email: 'taken@example.com',
        destination_personal_number: '+51988888888',
        is_verified: true,
        telnyx_number: '+18005550999',
      });

      const fresh = await register({
        email: 'fresh@example.com',
        password: PASSWORD,
        telephoneNumber: PHONE_NATIONAL,
      });
      const taken = await register({
        email: 'taken@example.com',
        password: PASSWORD,
        telephoneNumber: PHONE_NATIONAL,
      });

      expect(fresh.status).toBe(taken.status);
      expect(fresh.body.statusCode).toBe(taken.body.statusCode);
      expect(fresh.body.message).toBe(taken.body.message);
      // No SMS is spent on the already-verified address.
      expect(telnyx.sentTo).toEqual([PHONE_E164]);
    });

    it('answers an unknown email on verify-phone exactly as a verified one (RF-5)', async () => {
      prisma.seedUser({
        email: 'verified@example.com',
        is_verified: true,
        telnyx_number: '+18005550999',
      });

      const verified = await verifyPhone({ email: 'verified@example.com', code: '123456' });
      const unknown = await verifyPhone({ email: 'ghost@example.com', code: '123456' });

      expect(verified.status).toBe(400);
      expect(verified.body.message).toBe(unknown.body.message);
      expect(verified.body.message).toBe(INVALID_CODE);
      expect(telnyx.verifyCalls).toHaveLength(0);
    });

    it('answers an unknown email on resend-code exactly as a verified one (RF-5)', async () => {
      prisma.seedUser({
        email: 'verified@example.com',
        is_verified: true,
        telnyx_number: '+18005550999',
      });

      const verified = await resendCode({ email: 'verified@example.com' });
      const unknown = await resendCode({ email: 'ghost@example.com' });

      expect(verified.status).toBe(201);
      expect(verified.body.statusCode).toBe(unknown.body.statusCode);
      expect(verified.body.message).toBe(unknown.body.message);
      expect(telnyx.sentTo).toHaveLength(0);
    });

    it('answers a race on the unique index with the same generic acknowledgement (RF-5)', async () => {
      // Simulates the concurrent duplicate the migration's unique indexes reject:
      // the insert raises P2002, which must surface as the ordinary 201, never 500.
      jest
        .spyOn(prisma.user, 'create')
        .mockRejectedValueOnce(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));

      const response = await register({
        email: 'race@example.com',
        password: PASSWORD,
        telephoneNumber: PHONE_NATIONAL,
      });

      expect(response.status).toBe(201);
      expect(response.body.message).toBe(ACKNOWLEDGEMENT);
      expect(telnyx.sentTo).toHaveLength(0);
    });
  });

  describe('rolling 1-hour resend limit (RF-14)', () => {
    it('allows 3 dispatches in the window and rejects the 4th with 429 (RF-14)', async () => {
      prisma.seedUser({ email: 'limit@example.com' });

      const first = await resendCode({ email: 'limit@example.com' });
      const second = await resendCode({ email: 'limit@example.com' });
      const third = await resendCode({ email: 'limit@example.com' });
      const fourth = await resendCode({ email: 'limit@example.com' });

      expect([first.status, second.status, third.status]).toEqual([201, 201, 201]);
      expect(fourth.status).toBe(429);
      expect(fourth.body.message).toMatch(/demasiados códigos/i);
      expect(telnyx.sentTo).toHaveLength(3);
    });
  });

  describe('Telnyx dispatch failure (RF-17)', () => {
    it('logs the failure, keeps the generic acknowledgement, and leaks no detail (RF-17)', async () => {
      telnyx.sendError = new Error('Telnyx down: internal detail');

      const response = await register({
        email: 'failed@example.com',
        password: PASSWORD,
        telephoneNumber: PHONE_NATIONAL,
      });

      expect(response.status).toBe(201);
      expect(response.body.message).toBe(ACKNOWLEDGEMENT);
      expect(prisma.logs).toHaveLength(1);
      expect(prisma.logs[0]).toMatchObject({ status: 'failed', telnyx_verification_id: null });
      expect(JSON.stringify(response.body)).not.toContain('internal detail');
    });
  });

  describe('Telnyx attempt-limit response (RF-13)', () => {
    it('invalidates the session and demands a new code without a Spanish detail leak', async () => {
      const user = prisma.seedUser({ email: 'attempts@example.com' });
      prisma.seedLog(user.user_id, 'pending');
      telnyx.verifyResult = {
        status: 'rejected',
        outcome: 'max_attempts_exceeded',
        responseCode: 'max_attempts_exceeded',
      };

      const response = await verifyPhone({ email: 'attempts@example.com', code: '111111' });

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(/nuevo código|reenv/i);
      expect(prisma.logs[0].status).toBe('invalidated');
      expect(prisma.users[0].is_verified).toBe(false);
    });

    it('returns a Spanish validation error for a plain rejection (RF-12, RF-26)', async () => {
      const user = prisma.seedUser({ email: 'wrong@example.com' });
      prisma.seedLog(user.user_id, 'pending');
      telnyx.verifyResult = { status: 'rejected', outcome: 'rejected' };

      const response = await verifyPhone({ email: 'wrong@example.com', code: '000000' });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe(INVALID_CODE);
      // A retryable miss leaves the session usable (RF-13/RF-18 contrast).
      expect(prisma.logs[0].status).toBe('pending');
    });
  });

  describe('24-hour unverified expiry at request time (RF-15)', () => {
    it('rejects verification for a 25h-old unverified account without calling Telnyx (RF-15)', async () => {
      prisma.ageUser(prisma.seedUser({ email: 'stale@example.com' }), 25);

      const expired = await verifyPhone({ email: 'stale@example.com', code: '123456' });
      const unknown = await verifyPhone({ email: 'ghost@example.com', code: '123456' });

      expect(expired.status).toBe(400);
      expect(expired.body.message).toBe(unknown.body.message);
      expect(telnyx.verifyCalls).toHaveLength(0);
      expect(telnyx.sentTo).toHaveLength(0);
    });

    it('sends no SMS and spends no budget resending to an expired account (RF-15)', async () => {
      prisma.ageUser(prisma.seedUser({ email: 'stale@example.com' }), 25);

      const response = await resendCode({ email: 'stale@example.com' });

      expect(response.status).toBe(201);
      expect(response.body.message).toBe(ACKNOWLEDGEMENT);
      expect(telnyx.sentTo).toHaveLength(0);
      expect(prisma.logs).toHaveLength(0);
    });
  });
});
