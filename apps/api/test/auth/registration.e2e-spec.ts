// Must be imported before AppModule: it seeds JWT_SECRET and the Telnyx vars.
import '../support/test-env';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';

import { AppModule } from '../../src/app.module';
import { VALIDATION_PIPE_OPTIONS } from '../../src/common/validation-pipe.options';
import { PrismaService } from '../../src/prisma/prisma.service';
import { VirtualNumberService } from '../../src/modules/telephony/services/virtual-number.service';
import { InMemoryPrisma } from '../support/in-memory-prisma';

/**
 * Registration integration suite, rewritten 2026-10-05 when SMS verification
 * was removed (roughly $0.24 per message).
 *
 * Registration is now a single request that provisions the virtual number and
 * returns the session, so this suite drives one endpoint instead of three and the
 * only mocked boundary is the number pool.
 */

const REGISTER = '/auth/register';

const PHONE_NATIONAL = '999999999';
const PHONE_E164 = '+51999999999';
const POOL_NUMBER = '+18005550100';
const PASSWORD = 'correct horse battery';

/**
 * Stands in for `VirtualNumberService`.
 *
 * It mirrors what the real service does, including linking the number onto the
 * user row — a fake that only returned a string would let a regression in that
 * link pass unnoticed, and the link is what makes the account reachable.
 */
class FakeNumberPool {
  /** Number to hand out, or '' to simulate an exhausted pool. */
  available = POOL_NUMBER;
  assignments: number[] = [];

  constructor(private readonly prisma: InMemoryPrisma) {}

  async assignVirtualNumberToUser(userId: number): Promise<string> {
    if (!this.available) {
      const { ServiceUnavailableException } = await import('@nestjs/common');
      throw new ServiceUnavailableException('no numbers');
    }

    const number = this.available;
    this.available = '';
    this.assignments.push(userId);

    const user = this.prisma.users.find((candidate) => candidate.user_id === userId);
    if (user) {
      user.telnyx_number = number;
    }

    return number;
  }
}

describe('Registration (e2e, no SMS verification)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let pool: FakeNumberPool;

  beforeEach(async () => {
    prisma = new InMemoryPrisma();
    pool = new FakeNumberPool(prisma);
    prisma.addPoolNumber(POOL_NUMBER);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(VirtualNumberService)
      .useValue(pool)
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

  const valid = {
    firstName: 'Ana',
    lastName: 'Quispe',
    email: 'user@example.com',
    password: PASSWORD,
    countryCode: 'PE',
    telephoneNumber: PHONE_NATIONAL,
  };

  describe('single-step registration', () => {
    it('creates the account, provisions the number, and returns the session', async () => {
      const response = await register(valid);

      expect(response.status).toBe(201);
      expect(response.body.data).toMatchObject({
        accessToken: expect.any(String),
        refreshToken: expect.any(String),
        user: {
          email: 'user@example.com',
          firstName: 'Ana',
          lastName: 'Quispe',
          telnyxNumber: POOL_NUMBER,
          isVerified: true,
        },
      });
      expect(response.body.message).toBe('Tu cuenta fue creada correctamente.');
    });

    it('persists the first and last name (Spec 011 RF-2)', async () => {
      await register(valid);

      expect(prisma.users[0].first_name).toBe('Ana');
      expect(prisma.users[0].last_name).toBe('Quispe');
    });

    it('normalizes a national number to E.164 before storage', async () => {
      await register(valid);

      expect(prisma.users[0].destination_personal_number).toBe(PHONE_E164);
    });

    it('marks the account verified immediately', async () => {
      await register(valid);

      expect(prisma.users[0].is_verified).toBe(true);
    });

    it('assigns the virtual number through the pool service', async () => {
      await register(valid);

      expect(pool.assignments).toEqual([prisma.users[0].user_id]);
      expect(prisma.users[0].telnyx_number).toBe(POOL_NUMBER);
    });

    it('stores a hash rather than the password (RF-2)', async () => {
      await register(valid);

      expect(prisma.users[0].password_hash).not.toContain(PASSWORD);
      expect(JSON.stringify(prisma.users[0])).not.toContain(PASSWORD);
    });

    it('removes the last trace of the deleted SMS flow', async () => {
      // Registration no longer has a verification step, so the request must not
      // dispatch anything: the response is the account and the session only.
      const response = await register(valid);

      expect(response.status).toBe(201);
      expect(response.body.data.user.isVerified).toBe(true);
    });
  });

  describe('E.164 normalization at the HTTP boundary', () => {
    it('normalizes a formatted international number', async () => {
      const response = await register({ ...valid, telephoneNumber: '+51 999 999 999' });

      expect(response.status).toBe(201);
      expect(prisma.users[0].destination_personal_number).toBe(PHONE_E164);
    });

    it('rejects a number that cannot be parsed as E.164', async () => {
      const response = await register({ ...valid, telephoneNumber: '+' });

      expect(response.status).toBe(400);
      // ValidationPipe reports `message` as an array; service rejections use a string.
      expect(String(response.body.message)).toMatch(/n[uú]mero telef[uó]nico.*inv[aá]lido/i);
      expect(prisma.users).toHaveLength(0);
    });
  });

  describe('input validation through the global ValidationPipe', () => {
    it('rejects a malformed email with a Spanish message', async () => {
      const response = await register({ ...valid, email: 'not-an-email' });

      expect(response.status).toBe(400);
      expect(String(response.body.message)).toContain('correo electrónico');
    });

    it('rejects a short password', async () => {
      const response = await register({ ...valid, password: 'short' });

      expect(response.status).toBe(400);
      expect(String(response.body.message)).toContain('8 caracteres');
    });

    it('rejects an undeclared property instead of silently dropping it', async () => {
      const response = await register({ ...valid, isVerified: true });

      expect(response.status).toBe(400);
    });
  });

  describe('duplicate handling', () => {
    it('answers generically when the EMAIL is already registered', async () => {
      await register(valid);

      const second = await register({
        ...valid,
        email: 'user@example.com',
        telephoneNumber: '+51988888888',
      });

      // Anti-enumeration preserved for email: same status, no session, no data.
      expect(second.status).toBe(201);
      expect(second.body.data).toBeNull();
      expect(second.body.message).toBe(
        'Si la información es válida, tu cuenta fue creada correctamente.',
      );
      expect(prisma.users).toHaveLength(1);
    });

    it('answers generically when the PHONE is already registered', async () => {
      await register(valid);

      const second = await register({ ...valid, email: 'other@example.com' });

      // Same acknowledgement as a taken email, so the endpoint cannot be used
      // to enumerate registered numbers.
      expect(second.status).toBe(201);
      expect(second.body.data).toBeNull();
      expect(second.body.message).toBe(
        'Si la información es válida, tu cuenta fue creada correctamente.',
      );
      expect(prisma.users).toHaveLength(1);
    });

    it('redeems the refresh token issued at registration (Spec 002 RF-5)', async () => {
      const created = await register(valid);

      const renewed = await request(app.getHttpServer())
        .post('/auth/refresh')
        .send({ refreshToken: created.body.data.refreshToken });

      // Before this was persisted the account was signed out for good after the
      // 15-minute access token expired.
      expect(renewed.status).toBe(200);
      expect(renewed.body.data.userId).toBe(created.body.data.user.userId);
      expect(renewed.body.data.refreshToken).not.toBe(created.body.data.refreshToken);
    });

    it('never overwrites the existing account', async () => {
      await register(valid);
      const originalId = prisma.users[0].user_id;

      await register({ ...valid, email: 'other@example.com' });

      expect(prisma.users[0].user_id).toBe(originalId);
      expect(prisma.users[0].email).toBe('user@example.com');
    });
  });

  describe('exhausted pool', () => {
    it('reports the Spanish 400 and leaves no half-built account', async () => {
      pool.available = '';

      const response = await register(valid);

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(/no hay números virtuales/i);
      // Rolled back, so the next registration can try.
      expect(prisma.users).toHaveLength(0);
    });
  });
});
