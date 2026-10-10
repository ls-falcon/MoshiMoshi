// Must be imported before AppModule: it seeds JWT_SECRET (and the Telnyx vars).
import '../support/test-env';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';

import { AppModule } from '../../src/app.module';
import { VALIDATION_PIPE_OPTIONS } from '../../src/common/validation-pipe.options';
import { PrismaService } from '../../src/prisma/prisma.service';
import { TokenService } from '../../src/modules/auth/services/token.service';
import { InMemoryPrisma } from '../support/in-memory-prisma';

const ENDPOINT = '/users/me/fcm-token';
const EMAIL = 'device@example.com';

describe('Device token registration (e2e)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let tokenService: TokenService;
  let userId: number;
  let accessToken: string;

  beforeEach(async () => {
    prisma = new InMemoryPrisma();
    const user = prisma.seedUser({ email: EMAIL, is_verified: true, is_active: true });
    userId = user.user_id;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();

    tokenService = app.get(TokenService);
    accessToken = tokenService.issueAccessToken({ user_id: userId, email: EMAIL });
  });

  afterEach(async () => {
    await app.close();
  });

  function tokenOf(id: number): string | null | undefined {
    return prisma.users.find((row) => row.user_id === id)?.fcm_token;
  }

  describe('authentication (RF-3, RF-4)', () => {
    it('refuses an unauthenticated registration', async () => {
      await request(app.getHttpServer())
        .patch(ENDPOINT)
        .send({ fcmToken: 'device-token-abc' })
        .expect(401);
    });

    it('refuses an unauthenticated clear', async () => {
      await request(app.getHttpServer()).delete(ENDPOINT).expect(401);
    });
  });

  describe('PATCH /users/me/fcm-token (RF-13)', () => {
    it('stores the token against the authenticated user', async () => {
      await request(app.getHttpServer())
        .patch(ENDPOINT)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ fcmToken: 'device-token-abc' })
        .expect(200);

      expect(tokenOf(userId)).toBe('device-token-abc');
    });

    it('overwrites the previous token, so one user owns one device', async () => {
      await request(app.getHttpServer())
        .patch(ENDPOINT)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ fcmToken: 'first-device' })
        .expect(200);

      await request(app.getHttpServer())
        .patch(ENDPOINT)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ fcmToken: 'second-device' })
        .expect(200);

      expect(tokenOf(userId)).toBe('second-device');
    });

    it('rejects an empty token before it reaches the database', async () => {
      await request(app.getHttpServer())
        .patch(ENDPOINT)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ fcmToken: '' })
        .expect(400);

      expect(tokenOf(userId)).toBeNull();
    });
  });

  describe('DELETE /users/me/fcm-token (RF-16)', () => {
    it('clears the token so the account is undeliverable again', async () => {
      await request(app.getHttpServer())
        .patch(ENDPOINT)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ fcmToken: 'device-token-abc' })
        .expect(200);

      await request(app.getHttpServer())
        .delete(ENDPOINT)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(tokenOf(userId)).toBeNull();
    });
  });
});
