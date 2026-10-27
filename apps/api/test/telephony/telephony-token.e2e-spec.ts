// Must be imported before AppModule: it seeds JWT_SECRET and the Telnyx vars.
import '../support/test-env';

import { INestApplication, ServiceUnavailableException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';

import { AppModule } from '../../src/app.module';
import { VALIDATION_PIPE_OPTIONS } from '../../src/common/validation-pipe.options';
import { PrismaService } from '../../src/prisma/prisma.service';
import { TokenService } from '../../src/modules/auth/services/token.service';
import {
  EPHEMERAL_TOKEN_UNAVAILABLE_MESSAGE,
  TelnyxWebRtcService,
} from '../../src/modules/telephony/services/telnyx-webrtc.service';
import type { EphemeralTelnyxToken } from '../../src/modules/telephony/services/telnyx-webrtc.service';
import { InMemoryPrisma } from '../support/in-memory-prisma';

/**
 * Spec 003 integration suite (RF-1 through RF-14).
 *
 * Drives the real HTTP stack — `AppModule`, the global `ValidationPipe`, the
 * guarded `TelephonyController`, and every service — over `supertest`. The two
 * external boundaries are replaced: PostgreSQL by `InMemoryPrisma` and the
 * Telnyx WebRTC API by a fake. The rate limiter and the JWT guard are the real
 * ones, so RF-4, RF-6, and the 429/403/503 mapping are exercised end to end.
 *
 * Access tokens are minted with the application's own `TokenService`, so the
 * guard verifies a genuinely signed token rather than a fixture.
 */

const TOKENS_ENDPOINT = '/telephony/tokens';
const VIRTUAL_NUMBER = '+18005550100';
const CREDENTIAL_ID = 'cred-e2e-1';
const SIP_USERNAME = 'gencred-user-e2e';
const COMMUNICATION_TOKEN = 'eyJhbGciOiJIUzUxMiJ9.e2e.payload.signature';
const ONE_HOUR_MS = 3600 * 1000;
const MASTER_KEY = process.env.TELNYX_API_KEY as string;
const CONNECTION_ID = process.env.TELNYX_CONNECTION_ID as string;

class FakeTelnyxWebRtc {
  calls: string[] = [];
  failure: Error | null = null;

  async issueEphemeralToken(virtualNumber: string): Promise<EphemeralTelnyxToken> {
    this.calls.push(virtualNumber);
    if (this.failure) {
      throw this.failure;
    }
    return {
      token: COMMUNICATION_TOKEN,
      credentialId: CREDENTIAL_ID,
      expiresAt: new Date(Date.now() + ONE_HOUR_MS),
      sipUsername: SIP_USERNAME,
    };
  }
}

describe('Spec 003 ephemeral telephony credentials (e2e)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let telnyx: FakeTelnyxWebRtc;
  let tokenService: TokenService;

  beforeEach(async () => {
    prisma = new InMemoryPrisma();
    telnyx = new FakeTelnyxWebRtc();

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(TelnyxWebRtcService)
      .useValue(telnyx)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();

    tokenService = app.get(TokenService);
  });

  afterEach(async () => {
    await app.close();
  });

  function seedEligibleUser(overrides: Record<string, unknown> = {}) {
    return prisma.seedUser({
      email: 'voice@example.com',
      is_verified: true,
      is_active: true,
      telnyx_number: VIRTUAL_NUMBER,
      ...overrides,
    });
  }

  function accessTokenFor(user: { user_id: number; email: string }): string {
    return tokenService.issueAccessToken({ user_id: user.user_id, email: user.email });
  }

  function requestToken(accessToken?: string) {
    const pending = request(app.getHttpServer()).post(TOKENS_ENDPOINT);
    return accessToken ? pending.set('Authorization', `Bearer ${accessToken}`) : pending;
  }

  describe('issuance (RF-1, RF-8, RF-12)', () => {
    it('issues a one-hour credential scoped to the user virtual number (RF-1, RF-12)', async () => {
      const user = seedEligibleUser();

      const response = await requestToken(accessTokenFor(user));

      expect(response.status).toBe(201);
      expect(response.body.statusCode).toBe(201);
      expect(response.body.message).toMatch(/token de telefonía/i);
      expect(response.body.data.token).toBe(COMMUNICATION_TOKEN);
      expect(response.body.data.virtualNumber).toBe(VIRTUAL_NUMBER);

      // Measured against the moment of assertion, the credential never outlives
      // one hour (RF-12) and does not undershoot it either.
      const expiresAt = new Date(response.body.data.expiresAt as string).getTime();
      const remainingMs = expiresAt - Date.now();
      expect(remainingMs).toBeLessThanOrEqual(ONE_HOUR_MS);
      expect(remainingMs).toBeGreaterThan(ONE_HOUR_MS - 10_000);

      expect(telnyx.calls).toEqual([VIRTUAL_NUMBER]);
    });

    it('returns exactly the wire contract, never internal identifiers (RF-2, RF-10)', async () => {
      const user = seedEligibleUser();

      const response = await requestToken(accessTokenFor(user));
      const serialized = JSON.stringify(response.body);

      expect(Object.keys(response.body.data).sort()).toEqual([
        'expiresAt',
        'sipUsername',
        'token',
        'virtualNumber',
      ]);
      expect(response.body.data.sipUsername).toBe(SIP_USERNAME);
      expect(serialized).not.toContain(CREDENTIAL_ID);
      expect(serialized).not.toContain(MASTER_KEY);
      expect(serialized).not.toContain(CONNECTION_ID);
    });

    it('records the issuance without persisting the communication token (RF-8, RF-10)', async () => {
      const user = seedEligibleUser();

      await requestToken(accessTokenFor(user));

      expect(prisma.telephonyTokenLogs).toHaveLength(1);
      const stored = prisma.telephonyTokenLogs[0];
      expect(stored.user_id).toBe(user.user_id);
      expect(stored.token_identifier).toBe(CREDENTIAL_ID);
      expect(stored.expires_at.getTime()).toBeGreaterThan(stored.issued_at.getTime());

      const serialized = JSON.stringify(stored);
      expect(serialized).not.toContain(COMMUNICATION_TOKEN);
      expect(serialized).not.toContain(MASTER_KEY);
    });
  });

  describe('authentication (RF-4)', () => {
    it('rejects a request with no access token over a uniform 401 (RF-4)', async () => {
      const response = await requestToken();

      expect(response.status).toBe(401);
      expect(response.body.message).toBe('No autorizado.');
      expect(telnyx.calls).toHaveLength(0);
    });

    it('rejects a malformed access token (RF-4)', async () => {
      const response = await requestToken('not-a-real-jwt');

      expect(response.status).toBe(401);
      expect(telnyx.calls).toHaveLength(0);
    });
  });

  describe('account eligibility (RF-5)', () => {
    it('rejects an unverified account without spending an upstream call (RF-5)', async () => {
      const user = seedEligibleUser({ is_verified: false });

      const response = await requestToken(accessTokenFor(user));

      expect(response.status).toBe(403);
      expect(response.body.message).toMatch(/activa y verificada/i);
      expect(telnyx.calls).toHaveLength(0);
      expect(prisma.telephonyTokenLogs).toHaveLength(0);
    });

    it('rejects a deactivated account (RF-5)', async () => {
      const user = seedEligibleUser({ is_active: false });

      const response = await requestToken(accessTokenFor(user));

      expect(response.status).toBe(403);
      expect(telnyx.calls).toHaveLength(0);
    });

    it('rejects a verified account with no virtual number (RF-1)', async () => {
      const user = seedEligibleUser({ telnyx_number: null });

      const response = await requestToken(accessTokenFor(user));

      expect(response.status).toBe(403);
      expect(telnyx.calls).toHaveLength(0);
    });
  });

  describe('rate limiting (RF-6)', () => {
    it('allows ten requests and rejects the eleventh with a Spanish 429 (RF-6, RF-14)', async () => {
      const user = seedEligibleUser();
      const token = accessTokenFor(user);

      for (let attempt = 1; attempt <= 10; attempt += 1) {
        const response = await requestToken(token);
        expect(response.status).toBe(201);
      }

      const eleventh = await requestToken(token);

      expect(eleventh.status).toBe(429);
      expect(eleventh.body.message).toMatch(/demasiados tokens/i);
      expect(prisma.telephonyTokenLogs).toHaveLength(10);
      expect(telnyx.calls).toHaveLength(10);
    });

    it('counts the limit per user (RF-6)', async () => {
      const first = seedEligibleUser({ email: 'first@example.com' });
      const second = seedEligibleUser({ email: 'second@example.com' });
      const firstToken = accessTokenFor(first);
      const secondToken = accessTokenFor(second);

      for (let attempt = 1; attempt <= 10; attempt += 1) {
        const response = await requestToken(firstToken);
        expect(response.status).toBe(201);
      }

      const otherUser = await requestToken(secondToken);
      expect(otherUser.status).toBe(201);
    });
  });

  describe('provider failure (RF-7)', () => {
    it('fails closed with a 503 and records nothing (RF-7)', async () => {
      const user = seedEligibleUser();
      telnyx.failure = new ServiceUnavailableException(EPHEMERAL_TOKEN_UNAVAILABLE_MESSAGE);

      const response = await requestToken(accessTokenFor(user));

      expect(response.status).toBe(503);
      expect(response.body.message).toBe(EPHEMERAL_TOKEN_UNAVAILABLE_MESSAGE);
      expect(prisma.telephonyTokenLogs).toHaveLength(0);
    });
  });
});
