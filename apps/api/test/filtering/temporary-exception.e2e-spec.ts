// Must be imported before AppModule: it seeds JWT_SECRET and the Telnyx vars.
import '../support/telnyx-webhook-key';
import '../support/test-env';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';

import { AppModule } from '../../src/app.module';
import { VALIDATION_PIPE_OPTIONS } from '../../src/common/validation-pipe.options';
import { PrismaService } from '../../src/prisma/prisma.service';
import { TokenService } from '../../src/modules/auth/services/token.service';
import { PersonalListSignalingFilterService } from '../../src/modules/filtering/services/personal-list-signaling-filter.service';
import { TelnyxCallControlService } from '../../src/modules/telephony/services/telnyx-call-control.service';
import { CallStreamingService } from '../../src/modules/telephony/services/call-streaming.service';
import { InMemoryPrisma } from '../support/in-memory-prisma';
import { signTelnyxWebhook } from '../support/telnyx-webhook-key';

/**
 * Spec 020 integration suite: the mirrored window and its effect on signalling.
 *
 * The device owns the countdown, so this suite drives the cloud half only — the
 * authenticated REST surface the device mirrors to, and a real signed
 * `call.initiated` webhook proving that an active window bypasses blocked
 * prefixes while the blacklist still rejects.
 *
 * The personal-list filter is replaced by a stub: the subject here is the order
 * of precedence, not the keyed hashing, which Spec 015's own suite covers with
 * the real service.
 */

const EXCEPTION = '/filtering/exception';
const PREFIXES = '/prefixes';
const WEBHOOK = '/webhooks/telnyx/call-control';
const VIRTUAL_NUMBER = '+18005550100';
const PREFIX_BLOCKED_ORIGIN = '+51149876543';
const BLACKLISTED_ORIGIN = '+51911111111';

class FakeCallControl {
  readonly rejects: Array<{ callControlId: string; cause: string }> = [];
  readonly answers: string[] = [];

  async rejectCall(callControlId: string, cause: string): Promise<boolean> {
    this.rejects.push({ callControlId, cause });
    return true;
  }

  async answerCall(callControlId: string): Promise<boolean> {
    this.answers.push(callControlId);
    return true;
  }

  async startStreaming(): Promise<boolean> {
    return true;
  }

  async hangupCall(): Promise<boolean> {
    return true;
  }

  async startPlayback(): Promise<boolean> {
    return true;
  }

  async stopPlayback(): Promise<boolean> {
    return true;
  }
}

function envelope(origin: string, callControlId: string) {
  return {
    data: {
      record_type: 'event',
      event_type: 'call.initiated',
      occurred_at: '2026-10-27T12:00:00.000Z',
      payload: {
        call_control_id: callControlId,
        from: origin,
        to: VIRTUAL_NUMBER,
        start_time: '2026-10-27T12:00:00.000Z',
      },
    },
  };
}

describe('Spec 020 temporary exception (e2e)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let callControl: FakeCallControl;
  let listFilter: { evaluate: jest.Mock; record: jest.Mock };
  let tokenService: TokenService;
  let accessToken: string;
  let userId: number;

  beforeEach(async () => {
    prisma = new InMemoryPrisma();
    callControl = new FakeCallControl();
    listFilter = {
      evaluate: jest.fn(async (_userId: number, origin: string) =>
        origin === BLACKLISTED_ORIGIN ? { verdict: 'BLOCK' } : { verdict: null },
      ),
      // Mirrors the real service's single write so the recorded verdict can be
      // asserted: the point here is which rule wrote it, not how.
      record: jest.fn(async (callId: number, decision: { verdict: string | null }) => {
        if (decision.verdict !== 'BLOCK') {
          return;
        }
        const row = prisma.calls.find((entry) => entry.call_id === callId);
        if (row) {
          row.final_status = 'BLOCKED_BLACKLIST';
          row.ended_at = new Date();
        }
      }),
    };

    const user = prisma.seedUser({
      email: 'exception@example.com',
      is_verified: true,
      is_active: true,
      telnyx_number: VIRTUAL_NUMBER,
    });
    userId = user.user_id;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(TelnyxCallControlService)
      .useValue(callControl)
      .overrideProvider(PersonalListSignalingFilterService)
      .useValue(listFilter)
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();

    tokenService = app.get(TokenService);
    accessToken = tokenService.issueAccessToken({ user_id: user.user_id, email: user.email });
  });

  afterEach(async () => {
    await app.get(CallStreamingService).disposeAll();
    await app.close();
  });

  function api() {
    return request(app.getHttpServer());
  }

  function authed() {
    return { Authorization: `Bearer ${accessToken}` };
  }

  function postWebhook(payload: Record<string, unknown>) {
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    return api()
      .post(WEBHOOK)
      .set('Content-Type', 'application/json')
      .set('telnyx-timestamp', timestamp)
      .set('telnyx-signature-ed25519', signTelnyxWebhook(body, timestamp))
      .send(body);
  }

  function activate(mode: string, durationMinutes: number) {
    return api().post(EXCEPTION).set(authed()).send({ mode, durationMinutes });
  }

  function callRecord(callControlId: string) {
    return prisma.calls.find((row) => row.telnyx_call_control_id === callControlId);
  }

  describe('authentication (RF-16)', () => {
    it('rejects every route without a verified token', async () => {
      expect((await api().get(EXCEPTION)).status).toBe(401);
      expect((await api().post(EXCEPTION).send({ mode: 'DIRECT_RING', durationMinutes: 15 })).status).toBe(
        401,
      );
      expect((await api().delete(EXCEPTION)).status).toBe(401);
    });
  });

  describe('activation (RF-1, RF-2)', () => {
    it('accepts the three durations and both modes', async () => {
      for (const [mode, minutes] of [
        ['DIRECT_RING', 15],
        ['BASIC_SCREENING', 30],
        ['DIRECT_RING', 60],
      ] as const) {
        const response = await activate(mode, minutes);

        expect(response.status).toBe(200);
        expect(response.body.data).toMatchObject({
          active: true,
          cloudActive: true,
          exception: { mode },
        });
      }
    });

    it('refuses a duration or a mode outside the closed sets (RF-1, RF-2)', async () => {
      expect((await activate('DIRECT_RING', 45)).status).toBe(400);
      expect((await activate('BLOCK_ALL', 15)).status).toBe(400);
    });

    it('reports the remaining window on read (RF-13)', async () => {
      await activate('DIRECT_RING', 15);

      const response = await api().get(EXCEPTION).set(authed());

      expect(response.status).toBe(200);
      expect(response.body.data.active).toBe(true);
      expect(Date.parse(response.body.data.exception.expiresAt)).toBeGreaterThan(Date.now());
    });

    it('does not disclose another account because the window is keyed by the token (RF-16)', async () => {
      await activate('DIRECT_RING', 15);
      const other = prisma.seedUser({
        email: 'other-exception@example.com',
        is_verified: true,
        telnyx_number: '+18005550199',
      });
      const otherToken = tokenService.issueAccessToken({
        user_id: other.user_id,
        email: other.email,
      });

      const response = await api()
        .get(EXCEPTION)
        .set({ Authorization: `Bearer ${otherToken}` });

      expect(response.status).toBe(200);
      expect(response.body.data.active).toBe(false);
    });
  });

  describe('signalling (RF-3, RF-4, RF-5, RF-6)', () => {
    beforeEach(async () => {
      // A blocked range that covers the prefix-blocked origin.
      await api().post(PREFIXES).set(authed()).send({ countryCode: 'PE', prefix: '14' });
    });

    it('rejects the prefix while no window is active (control case)', async () => {
      await postWebhook(envelope(PREFIX_BLOCKED_ORIGIN, 'v3:exception-control'));

      expect(callControl.rejects).toHaveLength(1);
      expect(callControl.answers).toHaveLength(0);
      expect(callRecord('v3:exception-control')?.final_status).toBe('BLOCKED_PREFIX');
    });

    it('bypasses the blocked prefix and rings directly in DIRECT_RING (RF-3, RF-6)', async () => {
      await activate('DIRECT_RING', 15);

      await postWebhook(envelope(PREFIX_BLOCKED_ORIGIN, 'v3:exception-direct'));

      expect(callControl.rejects).toHaveLength(0);
      expect(callControl.answers).toEqual(['v3:exception-direct']);
      expect(callRecord('v3:exception-direct')?.final_status).not.toBe('BLOCKED_PREFIX');
    });

    it('bypasses the blocked prefix in BASIC_SCREENING too (RF-4, RF-6)', async () => {
      await activate('BASIC_SCREENING', 30);

      await postWebhook(envelope(PREFIX_BLOCKED_ORIGIN, 'v3:exception-basic'));

      expect(callControl.rejects).toHaveLength(0);
      expect(callControl.answers).toEqual(['v3:exception-basic']);
    });

    it('still rejects a blacklisted number during the window (RF-5)', async () => {
      await activate('DIRECT_RING', 15);

      await postWebhook(envelope(BLACKLISTED_ORIGIN, 'v3:exception-blacklist'));

      expect(callControl.rejects).toHaveLength(1);
      expect(callControl.answers).toHaveLength(0);
      expect(callRecord('v3:exception-blacklist')?.final_status).toBe('BLOCKED_BLACKLIST');
    });
  });

  describe('restore (RF-10, RF-11)', () => {
    it('restores the configuration when the user cancels (RF-11)', async () => {
      await activate('DIRECT_RING', 15);

      const response = await api().delete(EXCEPTION).set(authed());

      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({ active: false, cloudActive: false });
      expect(prisma.filteringConfigs[0].temp_exception_active).toBe(false);
      expect(prisma.filteringConfigs[0].profile_status_before).toBeNull();
    });

    it('treats an expired window as inactive before the restore job has run (RF-10)', async () => {
      prisma.seedFilteringConfig({
        user_id: userId,
        temp_exception_active: true,
        exception_mode: 'DIRECT_RING',
        exception_started_at: new Date(Date.now() - 20 * 60_000),
        exception_expires_at: new Date(Date.now() - 5 * 60_000),
        profile_status: 'AVAILABLE',
        profile_status_before: 'REST',
      });

      const response = await api().get(EXCEPTION).set(authed());

      expect(response.body.data.active).toBe(false);
      expect(response.body.data.cloudActive).toBe(false);
    });
  });
});
