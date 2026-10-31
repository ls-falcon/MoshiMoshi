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
 * Spec 022 integration suite: the availability profile and the STRICT handoff.
 *
 * Drives the authenticated profile route and a real signed `call.initiated` through
 * the STRICT branch, proving that an unknown caller reaches the mailbox without the
 * assistant speaking and without the device being rung.
 */

const PROFILE = '/filtering/profile';
const WEBHOOK = '/webhooks/telnyx/call-control';
const VIRTUAL_NUMBER = '+18005550100';
const UNKNOWN_ORIGIN = '+51900000000';
const CALL_CONTROL_ID = 'v3:profile-e2e-1';

class FakeCallControl {
  readonly answers: string[] = [];
  readonly hangups: string[] = [];
  readonly spoken: string[] = [];
  readonly recordings: string[] = [];
  readonly transcriptions: string[] = [];

  async answerCall(callControlId: string): Promise<boolean> {
    this.answers.push(callControlId);
    return true;
  }

  async hangupCall(callControlId: string): Promise<boolean> {
    this.hangups.push(callControlId);
    return true;
  }

  async speak(callControlId: string, text: string): Promise<boolean> {
    this.spoken.push(`${callControlId}:${text}`);
    return true;
  }

  async startRecording(callControlId: string): Promise<boolean> {
    this.recordings.push(callControlId);
    return true;
  }

  async stopRecording(): Promise<boolean> {
    return true;
  }

  async startTranscription(callControlId: string): Promise<boolean> {
    this.transcriptions.push(callControlId);
    return true;
  }

  async stopTranscription(): Promise<boolean> {
    return true;
  }

  async rejectCall(): Promise<boolean> {
    return true;
  }

  async startPlayback(): Promise<boolean> {
    return true;
  }

  async stopPlayback(): Promise<boolean> {
    return true;
  }

  async bridgeCall(): Promise<boolean> {
    return true;
  }
}

function initiated(callControlId: string, from: string) {
  return {
    data: {
      record_type: 'event',
      event_type: 'call.initiated',
      occurred_at: '2026-10-30T12:00:00.000Z',
      payload: {
        call_control_id: callControlId,
        from,
        to: VIRTUAL_NUMBER,
        start_time: '2026-10-30T12:00:00.000Z',
      },
    },
  };
}

function speakEnded(callControlId: string) {
  return {
    data: {
      record_type: 'event',
      event_type: 'call.speak.ended',
      occurred_at: '2026-10-30T12:00:05.000Z',
      payload: { call_control_id: callControlId },
    },
  };
}

describe('Spec 022 availability profiles (e2e)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let callControl: FakeCallControl;
  let tokenService: TokenService;
  let accessToken: string;
  let userId: number;

  beforeEach(async () => {
    prisma = new InMemoryPrisma();
    callControl = new FakeCallControl();

    const user = prisma.seedUser({
      email: 'profiles@example.com',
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
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();

    tokenService = app.get(TokenService);
    accessToken = tokenService.issueAccessToken({ user_id: user.user_id, email: user.email });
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

  describe('the profile route (RF-1, RF-10, RF-12, RF-18)', () => {
    it('defaults to AVAILABLE and persists a selection', async () => {
      const initial = await api().get(PROFILE).set(authed());
      expect(initial.status).toBe(200);
      expect(initial.body.data).toBe('AVAILABLE');

      const saved = await api().put(PROFILE).set(authed()).send({ profile: 'STRICT' });
      expect(saved.status).toBe(200);
      expect(saved.body.data).toBe('STRICT');

      const reread = await api().get(PROFILE).set(authed());
      expect(reread.body.data).toBe('STRICT');
    });

    it('refuses a profile outside the three (RF-1)', async () => {
      const response = await api().put(PROFILE).set(authed()).send({ profile: 'MEETING' });
      expect(response.status).toBe(400);
    });

    it('keeps one account out of another profile (RF-18)', async () => {
      await api().put(PROFILE).set(authed()).send({ profile: 'STRICT' });
      const other = prisma.seedUser({
        email: 'other-profile@example.com',
        is_verified: true,
        telnyx_number: '+18005550199',
      });
      const otherToken = tokenService.issueAccessToken({
        user_id: other.user_id,
        email: other.email,
      });

      const response = await api()
        .get(PROFILE)
        .set({ Authorization: `Bearer ${otherToken}` });

      expect(response.status).toBe(200);
      expect(response.body.data).toBe('AVAILABLE');
    });
  });

  describe('STRICT signalling (RF-5, RF-6, RF-7)', () => {
    it('hands an unknown caller to the mailbox without the assistant', async () => {
      await api().put(PROFILE).set(authed()).send({ profile: 'STRICT' });

      await postWebhook(initiated(CALL_CONTROL_ID, UNKNOWN_ORIGIN));

      // Answered, but no assistant prompt: the only speech is the mailbox greeting,
      // and no synthetic-voice detection is requested.
      expect(callControl.answers).toContain(CALL_CONTROL_ID);
      expect(callControl.spoken.some((entry) => entry.includes('nombre'))).toBe(false);
      expect(callControl.spoken.some((entry) => entry.includes('buzón') || entry.includes('mensaje')))
        .toBe(true);

      await postWebhook(speakEnded(CALL_CONTROL_ID));
      expect(callControl.recordings).toContain(CALL_CONTROL_ID);
      expect(callControl.transcriptions).toContain(CALL_CONTROL_ID);
      expect(callControl.hangups).not.toContain(CALL_CONTROL_ID);
    });

    it('keeps the profile scoped to the account that set it', async () => {
      await api().put(PROFILE).set(authed()).send({ profile: 'STRICT' });

      expect(prisma.filteringConfigs[0].profile_status).toBe('STRICT');
      expect(prisma.filteringConfigs[0].user_id).toBe(userId);
    });
  });
});
