// Installs a generated Ed25519 public key, then the shared JWT/Telnyx env.
// Both must run before AppModule so ConfigModule observes them.
import '../support/telnyx-webhook-key';
import '../support/test-env';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';

import { AppModule } from '../../src/app.module';
import { VALIDATION_PIPE_OPTIONS } from '../../src/common/validation-pipe.options';
import { PrismaService } from '../../src/prisma/prisma.service';
import { TokenService } from '../../src/modules/auth/services/token.service';
import {
  TELNYX_SIGNATURE_HEADER,
  TELNYX_TIMESTAMP_HEADER,
} from '../../src/modules/telephony/guards/telnyx-webhook.guard';
import { TelnyxCallControlService } from '../../src/modules/telephony/services/telnyx-call-control.service';
import { AssistantScreeningService } from '../../src/modules/telephony/services/assistant-screening.service';
import { InMemoryPrisma } from '../support/in-memory-prisma';
import { signTelnyxWebhook } from '../support/telnyx-webhook-key';

/**
 * Spec 004 integration suite (RF-3 through RF-17).
 *
 * Drives the real HTTP stack — `AppModule` with `rawBody` enabled, the real
 * `TelnyxWebhookGuard` (Ed25519), `CallEventParserService`, `InboundCallService`,
 * the real JWT guard, and `CallController` — over `supertest`. Only two
 * boundaries are replaced: PostgreSQL by `InMemoryPrisma`, and the Telnyx Call
 * Control API by `FakeTelnyxCallControl`, so no real key or network call is
 * involved. The key pair is generated per run and its public half is installed
 * before the app is built, so a valid signature really verifies.
 */

const WEBHOOK = '/webhooks/telnyx/call-control';
const CALLS = '/calls';

const VIRTUAL_NUMBER = '+18005550100';
const ORIGIN_NUMBER = '+51999999999';
const UNKNOWN_NUMBER = '+18005559999';
const CONTROL_ID = 'v3:e2e-call-1';

class FakeTelnyxCallControl {
  rejections: Array<{ callControlId: string; cause: string }> = [];
  answers: string[] = [];

  async rejectCall(callControlId: string, cause: string): Promise<boolean> {
    this.rejections.push({ callControlId, cause });
    return true;
  }

  // Spec 005 RF-1: `call.initiated` now answers the call, so these must exist.
  // Without them the controller would call `undefined` and answer the webhook
  // with outcome "error" instead of "processed".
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

  // Spec 009 RF-1: the answered call also starts the ringback tone, so playback
  // must exist. Like the methods above, a missing one would surface as an
  // `outcome: "error"` acknowledgement instead of the expected "processed".
  readonly playbacks: Array<{ callControlId: string; url: string }> = [];

  async startPlayback(
    callControlId: string,
    options: { audioUrl: string },
  ): Promise<boolean> {
    this.playbacks.push({ callControlId, url: options.audioUrl });
    return true;
  }

  async stopPlayback(): Promise<boolean> {
    return true;
  }
}

interface EnvelopeOptions {
  callControlId?: string | null;
  from?: string | null;
  to?: string | null;
  startTime?: string;
}

function envelope(
  eventType: string,
  {
    callControlId = CONTROL_ID,
    from = ORIGIN_NUMBER,
    to = VIRTUAL_NUMBER,
    startTime,
  }: EnvelopeOptions = {},
): Record<string, unknown> {
  return {
    data: {
      event_type: eventType,
      occurred_at: new Date().toISOString(),
      payload: {
        call_control_id: callControlId,
        from,
        to,
        start_time: startTime ?? new Date().toISOString(),
      },
    },
  };
}

describe('Spec 004 inbound call ingestion (e2e)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let callControl: FakeTelnyxCallControl;
  let tokenService: TokenService;

  beforeEach(async () => {
    prisma = new InMemoryPrisma();
    callControl = new FakeTelnyxCallControl();

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(TelnyxCallControlService)
      .useValue(callControl)
      // Spec 018 owns the assistant path; this suite asserts ingestion and the
      // signed-webhook contract, so the speaking is stubbed out of the way.
      .overrideProvider(AssistantScreeningService)
      .useValue({
        start: jest.fn().mockResolvedValue(undefined),
        handleSpeakEnded: jest.fn().mockResolvedValue(undefined),
        handleTranscription: jest.fn().mockResolvedValue(undefined),
        handleHangup: jest.fn().mockResolvedValue(undefined),
      })
      .compile();

    // rawBody is what the guard signs/verifies over (RF-16); the e2e must build
    // the app the same way `main.ts` does.
    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();

    tokenService = app.get(TokenService);
  });

  afterEach(async () => {
    await app.close();
  });

  function postWebhook(
    payload: Record<string, unknown>,
    options: { signed?: boolean; timestamp?: string } = {},
  ) {
    const body = JSON.stringify(payload);
    const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
    const pending = request(app.getHttpServer())
      .post(WEBHOOK)
      .set('Content-Type', 'application/json');

    if (options.signed !== false) {
      pending
        .set(TELNYX_TIMESTAMP_HEADER, timestamp)
        .set(TELNYX_SIGNATURE_HEADER, signTelnyxWebhook(body, timestamp));
    }

    return pending.send(body);
  }

  function accessTokenFor(user: { user_id: number; email: string }): string {
    return tokenService.issueAccessToken({ user_id: user.user_id, email: user.email });
  }

  function seedRecipient(overrides: Record<string, unknown> = {}) {
    return prisma.seedUser({
      email: 'recipient@example.com',
      is_verified: true,
      is_active: true,
      telnyx_number: VIRTUAL_NUMBER,
      ...overrides,
    });
  }

  describe('webhook authenticity (RF-16)', () => {
    it('rejects an unsigned delivery with 401 and records nothing', async () => {
      const response = await postWebhook(envelope('call.initiated'), { signed: false });

      expect(response.status).toBe(401);
      expect(prisma.calls).toHaveLength(0);
    });

    it('accepts a correctly signed delivery', async () => {
      seedRecipient();

      const response = await postWebhook(envelope('call.initiated'));

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({ received: true, outcome: 'processed' });
    });

    it('rejects a body that does not match the signature (tamper)', async () => {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signedBody = JSON.stringify(envelope('call.initiated'));
      const tamperedBody = JSON.stringify(
        envelope('call.initiated', { callControlId: 'v3:attacker' }),
      );

      const response = await request(app.getHttpServer())
        .post(WEBHOOK)
        .set('Content-Type', 'application/json')
        .set(TELNYX_TIMESTAMP_HEADER, timestamp)
        .set(TELNYX_SIGNATURE_HEADER, signTelnyxWebhook(signedBody, timestamp))
        .send(tamperedBody);

      expect(response.status).toBe(401);
      expect(prisma.calls).toHaveLength(0);
    });

    it('rejects a stale but validly signed delivery (replay window)', async () => {
      const staleTimestamp = String(Math.floor(Date.now() / 1000) - 3600);

      const response = await postWebhook(envelope('call.initiated'), {
        timestamp: staleTimestamp,
      });

      expect(response.status).toBe(401);
      expect(prisma.calls).toHaveLength(0);
    });
  });

  describe('call.initiated ingestion (RF-5, RF-6, RF-7, RF-9)', () => {
    it('creates a RINGING record for an active recipient and normalizes the origin', async () => {
      const recipient = seedRecipient();

      const response = await postWebhook(envelope('call.initiated'));

      expect(response.status).toBe(200);
      expect(prisma.calls).toHaveLength(1);
      expect(prisma.calls[0]).toMatchObject({
        user_id: recipient.user_id,
        telnyx_call_control_id: CONTROL_ID,
        origin_number: ORIGIN_NUMBER,
        final_status: 'RINGING',
      });
    });

    it('is idempotent: a duplicate delivery yields a single record (RF-7)', async () => {
      seedRecipient();

      await postWebhook(envelope('call.initiated'));
      const second = await postWebhook(envelope('call.initiated'));

      expect(second.status).toBe(200);
      expect(prisma.calls).toHaveLength(1);
    });

    it('records an anonymous caller id as ANONYMOUS (RF-4)', async () => {
      seedRecipient();

      await postWebhook(envelope('call.initiated', { from: 'anonymous' }));

      expect(prisma.calls[0].origin_number).toBe('ANONYMOUS');
    });

    it('rejects a call to an unassigned number without creating a record (RF-8, RF-11)', async () => {
      const response = await postWebhook(envelope('call.initiated', { to: UNKNOWN_NUMBER }));

      expect(response.status).toBe(200);
      expect(prisma.calls).toHaveLength(0);
      expect(callControl.rejections).toEqual([
        { callControlId: CONTROL_ID, cause: 'CALL_REJECTED' },
      ]);
    });

    it('rejects a call to a deactivated account with USER_BUSY (RF-8)', async () => {
      seedRecipient({ is_active: false });

      await postWebhook(envelope('call.initiated'));

      expect(prisma.calls).toHaveLength(0);
      expect(callControl.rejections).toEqual([
        { callControlId: CONTROL_ID, cause: 'USER_BUSY' },
      ]);
    });

    it('acknowledges an unsupported event without side effects (RF-3)', async () => {
      seedRecipient();

      const response = await postWebhook(envelope('call.bridged'));

      expect(response.status).toBe(200);
      expect(response.body.data.outcome).toBe('ignored');
      expect(prisma.calls).toHaveLength(0);
    });
  });

  describe('call.answered and call.hangup (RF-10)', () => {
    it('leaves the record untouched on call.answered', async () => {
      seedRecipient();
      await postWebhook(envelope('call.initiated'));

      await postWebhook(envelope('call.answered'));

      expect(prisma.calls[0].final_status).toBe('RINGING');
      expect(prisma.calls[0].ended_at).toBeNull();
    });

    it('closes a live call with a duration on call.hangup', async () => {
      const recipient = seedRecipient();
      prisma.seedCall({
        user_id: recipient.user_id,
        telnyx_call_control_id: CONTROL_ID,
        started_at: new Date(Date.now() - 30_000),
        final_status: 'RINGING',
      });

      await postWebhook(envelope('call.hangup'));

      const call = prisma.calls[0];
      expect(call.final_status).toBe('COMPLETED');
      expect(call.ended_at).not.toBeNull();
      expect(call.duration_seconds).toBeGreaterThanOrEqual(29);
    });

    it('never overwrites a terminal verdict with COMPLETED', async () => {
      const recipient = seedRecipient();
      prisma.seedCall({
        user_id: recipient.user_id,
        telnyx_call_control_id: CONTROL_ID,
        final_status: 'BLOCKED_PREFIX',
        started_at: new Date(Date.now() - 5_000),
      });

      await postWebhook(envelope('call.hangup'));

      expect(prisma.calls[0].final_status).toBe('BLOCKED_PREFIX');
      expect(prisma.calls[0].ended_at).not.toBeNull();
    });

    it('treats a duplicate hangup as a no-op', async () => {
      const recipient = seedRecipient();
      const endedAt = new Date(Date.now() - 60_000);
      prisma.seedCall({
        user_id: recipient.user_id,
        telnyx_call_control_id: CONTROL_ID,
        final_status: 'COMPLETED',
        ended_at: endedAt,
        duration_seconds: 42,
      });

      await postWebhook(envelope('call.hangup'));

      expect(prisma.calls[0].ended_at?.getTime()).toBe(endedAt.getTime());
      expect(prisma.calls[0].duration_seconds).toBe(42);
    });
  });

  describe('call history API (RF-12, RF-15, RF-17)', () => {
    it('rejects an unauthenticated request with 401', async () => {
      const response = await request(app.getHttpServer()).get(CALLS);

      expect(response.status).toBe(401);
    });

    it('returns only the token subject calls, newest first, in Spanish (RF-12, RF-17)', async () => {
      const owner = seedRecipient();
      const stranger = prisma.seedUser({ email: 'stranger@example.com', telnyx_number: '+18005550777' });
      prisma.seedCall({
        user_id: owner.user_id,
        origin_number: ORIGIN_NUMBER,
        started_at: new Date('2026-10-02T10:00:00.000Z'),
        final_status: 'COMPLETED',
        ended_at: new Date('2026-10-02T10:01:00.000Z'),
        duration_seconds: 60,
      });
      prisma.seedCall({
        user_id: owner.user_id,
        origin_number: '+51988888888',
        started_at: new Date('2026-10-02T12:00:00.000Z'),
        final_status: 'RINGING',
      });
      prisma.seedCall({ user_id: stranger.user_id, origin_number: '+51977777777' });

      const response = await request(app.getHttpServer())
        .get(CALLS)
        .set('Authorization', `Bearer ${accessTokenFor(owner)}`);

      expect(response.status).toBe(200);
      expect(response.body.statusCode).toBe(200);
      expect(response.body.data).toHaveLength(2);
      expect(response.body.data.map((row: { callId: number }) => row.callId)).toEqual([2, 1]);
      expect(response.body.data[0].status).toBe('RINGING');
      expect(response.body.data[0].statusLabel).toBe('Timbrando');
      expect(response.body.data[1].statusLabel).toBe('Llamada completada');
      expect(JSON.stringify(response.body)).not.toContain('51977777777');
    });

    it('ignores a caller-supplied user id, so cross-user reads are impossible (RF-15)', async () => {
      const owner = seedRecipient();
      const stranger = prisma.seedUser({ email: 'stranger@example.com', telnyx_number: '+18005550777' });
      prisma.seedCall({ user_id: owner.user_id });
      prisma.seedCall({ user_id: stranger.user_id });

      const response = await request(app.getHttpServer())
        .get(`${CALLS}?userId=${stranger.user_id}`)
        .set('Authorization', `Bearer ${accessTokenFor(owner)}`);

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveLength(1);
      expect(response.body.data[0].callId).toBe(1);
    });
  });
});
