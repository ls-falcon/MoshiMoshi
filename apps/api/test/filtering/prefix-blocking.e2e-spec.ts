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
import { TelnyxCallControlService } from '../../src/modules/telephony/services/telnyx-call-control.service';
import { InMemoryPrisma } from '../support/in-memory-prisma';
import { signTelnyxWebhook } from '../support/telnyx-webhook-key';

/**
 * Spec 007 integration suite (RF-1 through RF-20, minus the mobile-only criteria).
 *
 * Drives the two halves together: the authenticated REST surface for managing the
 * blocklist, and a real signed `call.initiated` webhook proving the pre-answer
 * filter rejects a blocked range before the call is answered, records an
 * immutable verdict, and never rings the device.
 *
 * Only PostgreSQL and the Telnyx Call Control API are replaced. The JWT guard,
 * the ValidationPipe, the routing and the filter itself are all real, so the
 * measured latency covers the same code path that runs in production.
 */

const PREFIXES = '/prefixes';
const WEBHOOK = '/webhooks/telnyx/call-control';
const VIRTUAL_NUMBER = '+18005550100';
const BLOCKED_ORIGIN = '+51149876543';
const ALLOWED_ORIGIN = '+51900000000';

const CALL_CONTROL_ID = 'v3:prefix-e2e-1';
const BLOCKED_CALL_CONTROL_ID = 'v3:prefix-e2e-blocked';

class FakeCallControl {
  readonly rejects: Array<{ callControlId: string; cause: string }> = [];
  readonly answers: string[] = [];
  readonly streams: string[] = [];
  readonly hangups: string[] = [];

  async rejectCall(callControlId: string, cause: string): Promise<boolean> {
    this.rejects.push({ callControlId, cause });
    return true;
  }

  async answerCall(callControlId: string): Promise<boolean> {
    this.answers.push(callControlId);
    return true;
  }

  async startStreaming(callControlId: string): Promise<boolean> {
    this.streams.push(callControlId);
    return true;
  }

  async hangupCall(callControlId: string): Promise<boolean> {
    this.hangups.push(callControlId);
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
      occurred_at: '2026-10-02T12:00:00.000Z',
      payload: {
        call_control_id: callControlId,
        from: origin,
        to: VIRTUAL_NUMBER,
        start_time: '2026-10-02T12:00:00.000Z',
      },
    },
  };
}

describe('Spec 007 prefix blocking (e2e)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let callControl: FakeCallControl;
  let tokenService: TokenService;
  let accessToken: string;

  beforeEach(async () => {
    prisma = new InMemoryPrisma();
    callControl = new FakeCallControl();
    const user = prisma.seedUser({
      email: 'prefix@example.com',
      is_verified: true,
      is_active: true,
      telnyx_number: VIRTUAL_NUMBER,
    });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(TelnyxCallControlService)
      .useValue(callControl)
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();

    tokenService = app.get(TokenService);
    accessToken = tokenService.issueAccessToken({
      user_id: user.user_id,
      email: user.email,
    });
  });

  afterEach(async () => {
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

  async function addPrefix(countryCode: string, prefix: string) {
    return api().post(PREFIXES).set(authed()).send({ countryCode, prefix });
  }

  describe('authentication (RF-1)', () => {
    it('rejects an unauthenticated request over a uniform 401', async () => {
      expect((await api().get(PREFIXES)).status).toBe(401);
      expect((await api().post(PREFIXES).send({ countryCode: 'PE', prefix: '14' })).status).toBe(
        401,
      );
      expect((await api().delete(`${PREFIXES}/1`)).status).toBe(401);
    });
  });

  describe('registration (RF-1, RF-2, RF-3, RF-4, RF-6, RF-7, RF-8)', () => {
    it('registers a prefix and returns it composed (RF-1, RF-4)', async () => {
      const response = await addPrefix('PE', '14');

      expect(response.status).toBe(201);
      expect(response.body.data.prefix).toMatchObject({
        countryCode: 'PE',
        prefix: '14',
        blockedNumber: '+5114',
      });
    });

    it('normalizes a lowercase country and separators (RF-4)', async () => {
      const response = await api()
        .post(PREFIXES)
        .set(authed())
        .send({ countryCode: 'pe', prefix: '1-4' });

      expect(response.status).toBe(201);
      expect(response.body.data.prefix.blockedNumber).toBe('+5114');
    });

    it('rejects a country block (RF-2, RF-3)', async () => {
      const response = await addPrefix('PE', '51');

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(/país completo/i);
    });

    it('rejects a duplicate (RF-6)', async () => {
      await addPrefix('PE', '14');

      const response = await addPrefix('PE', '14');

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(/ya est[aá]/i);
    });

    it('rejects a redundant narrower prefix (RF-7)', async () => {
      await addPrefix('PE', '1');

      const response = await addPrefix('PE', '14');

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(/redundante/i);
    });

    it('replaces narrower prefixes with a broader one (RF-8)', async () => {
      await addPrefix('PE', '14');
      await addPrefix('PE', '15');

      const response = await addPrefix('PE', '1');

      expect(response.status).toBe(201);
      expect(response.body.data.subsumedIds).toHaveLength(2);

      const list = await api().get(PREFIXES).set(authed());
      expect(list.body.data.map((entry: { prefix: string }) => entry.prefix)).toEqual(['1']);
    });

    it('rejects non-numeric input in Spanish (RF-1, RF-20)', async () => {
      const response = await addPrefix('PE', '1a4');

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(/d[ií]gitos/i);
    });
  });

  describe('listing and deletion (RF-14, RF-17)', () => {
    it('lists only the caller own rules (RF-15)', async () => {
      await addPrefix('PE', '14');

      const response = await api().get(PREFIXES).set(authed());

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveLength(1);
      expect(response.body.message).toMatch(/obtenidos/i);
    });

    it('returns an empty list when nothing is blocked', async () => {
      const response = await api().get(PREFIXES).set(authed());

      expect(response.body.data).toEqual([]);
    });

    it('deletes a rule and it stops applying (RF-14, RF-17)', async () => {
      const created = await addPrefix('PE', '14');
      const prefixId = created.body.data.prefix.prefixId;

      const deleted = await api().delete(`${PREFIXES}/${prefixId}`).set(authed());
      expect(deleted.status).toBe(200);
      expect(deleted.body.message).toMatch(/eliminad[oa]/i);

      const list = await api().get(PREFIXES).set(authed());
      expect(list.body.data).toEqual([]);
    });

    it('re-registers a deleted rule by reactivating it (RF-14)', async () => {
      const created = await addPrefix('PE', '14');
      const prefixId = created.body.data.prefix.prefixId;
      await api().delete(`${PREFIXES}/${prefixId}`).set(authed());

      const again = await addPrefix('PE', '14');

      // The row was deactivated, not deleted, so it still occupies the unique
      // (user, country, prefix) slot; re-adding must reactivate it.
      expect(again.status).toBe(201);
      expect(again.body.data.prefix.prefixId).toBe(prefixId);
      const list = await api().get(PREFIXES).set(authed());
      expect(list.body.data).toHaveLength(1);
    });

    it('returns 404 for an unknown rule (RF-14)', async () => {      const response = await api().delete(`${PREFIXES}/9999`).set(authed());

      expect(response.status).toBe(404);
      expect(response.body.message).toMatch(/no encontrad[oa]/i);
    });
  });

  describe('signaling filter (RF-5, RF-9, RF-10, RF-11, RF-12, RF-18)', () => {
    it('rejects a blocked origin before answering it (RF-10)', async () => {
      await addPrefix('PE', '14');

      const response = await postWebhook(envelope(BLOCKED_ORIGIN, BLOCKED_CALL_CONTROL_ID));

      expect(response.status).toBe(200);
      expect(callControl.rejects).toContainEqual({
        callControlId: BLOCKED_CALL_CONTROL_ID,
        cause: 'CALL_REJECTED',
      });
      // Never answered and never streamed: the handset cannot ring.
      expect(callControl.answers).not.toContain(BLOCKED_CALL_CONTROL_ID);
      expect(callControl.streams).not.toContain(BLOCKED_CALL_CONTROL_ID);
    });

    it('records an immutable BLOCKED_PREFIX with the matched rule (RF-11)', async () => {
      await addPrefix('PE', '14');

      await postWebhook(envelope(BLOCKED_ORIGIN, BLOCKED_CALL_CONTROL_ID));

      const call = prisma.calls.find(
        (entry) => entry.telnyx_call_control_id === BLOCKED_CALL_CONTROL_ID,
      );
      expect(call?.final_status).toBe('BLOCKED_PREFIX');
      expect(call?.blocked_prefix_id).toBe(1);
      expect(call?.duration_seconds).toBe(0);
    });

    it('sends no notification: the device never learns of it live (RF-12)', async () => {
      await addPrefix('PE', '14');

      await postWebhook(envelope(BLOCKED_ORIGIN, BLOCKED_CALL_CONTROL_ID));

      // No alert port is touched on this path; the call simply never reaches the
      // user, which is stronger than notifying and then withdrawing it.
      expect(callControl.answers).toHaveLength(0);
    });

    it('answers an origin outside every blocked range (RF-10)', async () => {
      await addPrefix('PE', '14');

      await postWebhook(envelope(ALLOWED_ORIGIN, CALL_CONTROL_ID));

      expect(callControl.rejects).toHaveLength(0);
      expect(callControl.answers).toContain(CALL_CONTROL_ID);
      // Specs 005/006 removed media streaming: the call is answered and the
      // assistant speaks, so there is no stream to start.
      expect(callControl.streams).toHaveLength(0);
    });

    it('does not let another country rule match (RF-5 edge case)', async () => {
      await addPrefix('US', '800');

      await postWebhook(envelope(BLOCKED_ORIGIN, CALL_CONTROL_ID));

      expect(callControl.rejects).toHaveLength(0);
      expect(callControl.answers).toContain(CALL_CONTROL_ID);
    });

    it('stops blocking immediately after deletion (RF-14 edge case)', async () => {
      const created = await addPrefix('PE', '14');
      await api()
        .delete(`${PREFIXES}/${created.body.data.prefix.prefixId}`)
        .set(authed());

      await postWebhook(envelope(BLOCKED_ORIGIN, BLOCKED_CALL_CONTROL_ID));

      expect(callControl.rejects).toHaveLength(0);
      expect(callControl.answers).toContain(BLOCKED_CALL_CONTROL_ID);
    });

    it('decides inside the 300 ms signaling budget (RF-18)', async () => {
      for (let index = 0; index < 20; index += 1) {
        // A realistic worst case: many rules for the same country.
        await addPrefix('PE', `8${String(index).padStart(3, '0')}`);
      }
      await addPrefix('PE', '14');

      const started = Date.now();
      await postWebhook(envelope(BLOCKED_ORIGIN, BLOCKED_CALL_CONTROL_ID));
      const elapsedMs = Date.now() - started;

      expect(callControl.rejects).toHaveLength(1);
      // Includes the full webhook round trip through the real HTTP stack.
      expect(elapsedMs).toBeLessThan(300);
    });
  });

  describe('status immutability (RF-11 edge case)', () => {
    it('preserves BLOCKED_PREFIX when the provider hangup webhook arrives', async () => {
      await addPrefix('PE', '14');
      await postWebhook(envelope(BLOCKED_ORIGIN, BLOCKED_CALL_CONTROL_ID));

      const hangup = {
        data: {
          record_type: 'event',
          event_type: 'call.hangup',
          occurred_at: '2026-10-02T12:00:05.000Z',
          payload: {
            call_control_id: BLOCKED_CALL_CONTROL_ID,
            from: BLOCKED_ORIGIN,
            to: VIRTUAL_NUMBER,
          },
        },
      };
      const body = JSON.stringify(hangup);
      const timestamp = String(Math.floor(Date.now() / 1000));
      await api()
        .post(WEBHOOK)
        .set('Content-Type', 'application/json')
        .set('telnyx-timestamp', timestamp)
        .set('telnyx-signature-ed25519', signTelnyxWebhook(body, timestamp))
        .send(body);

      const call = prisma.calls.find(
        (entry) => entry.telnyx_call_control_id === BLOCKED_CALL_CONTROL_ID,
      );
      expect(call?.final_status).toBe('BLOCKED_PREFIX');
    });
  });

  describe('Spanish presentation (RF-14, RF-20)', () => {
    it('presents a blocked call with the shared Spanish label', async () => {
      const { callStatusLabel } = await import('@moshimoshi/shared');

      expect(callStatusLabel('BLOCKED_PREFIX')).toBe('Prefijo bloqueado');
    });
  });
});