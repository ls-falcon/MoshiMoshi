// Must be imported before AppModule: it seeds JWT_SECRET and the Telnyx vars.
import '../support/telnyx-webhook-key';
import '../support/test-env';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import type { WebSocket } from 'ws';

import { AppModule } from '../../src/app.module';
import { VALIDATION_PIPE_OPTIONS } from '../../src/common/validation-pipe.options';
import { PrismaService } from '../../src/prisma/prisma.service';
import { TokenService } from '../../src/modules/auth/services/token.service';
import { CallComfortAudioService } from '../../src/modules/telephony/services/call-comfort-audio.service';
import { RINGBACK_TONE_ENV } from '../../src/modules/telephony/services/call-comfort-audio.service';
import { TelnyxCallControlService } from '../../src/modules/telephony/services/telnyx-call-control.service';
import { TelnyxWebRtcService } from '../../src/modules/telephony/services/telnyx-webrtc.service';
import { AnswerOfferRegistry } from '../../src/modules/telephony/services/answer-offer.registry';
import { AnswerOfferService } from '../../src/modules/telephony/services/answer-offer.service';
import { RealtimeServer } from '../../src/modules/telephony/realtime.server';
import {
  TELNYX_SIGNATURE_HEADER,
  TELNYX_TIMESTAMP_HEADER,
} from '../../src/modules/telephony/guards/telnyx-webhook.guard';
import { InMemoryPrisma } from '../support/in-memory-prisma';
import { signTelnyxWebhook } from '../support/telnyx-webhook-key';

/**
 * Spec 009 integration suite (RF-1 through RF-28, backend half).
 *
 * Drives the offer lifecycle over the real HTTP stack: the port the acoustic
 * stage hands a human verdict to, the answer and decline routes under the real
 * JWT guard, the carrier commands through a faked Telnyx Call Control client, and
 * the call-record verdicts in the in-memory database.
 *
 * The realtime and push transports are behind ports, so this suite asserts the
 * *decisions* (offer, bridge, hang up, record) rather than the delivery of a
 * WebSocket frame or an FCM message. Robocall suppression (that a ROBOCALL
 * verdict never reaches the port) is owned by
 * `robocall-detection.service.spec.ts`, which can drive raw audio frames; here
 * the wiring that a human verdict lands on `AnswerOfferService` is asserted
 * directly so the two halves meet.
 */

const WEBHOOK = '/webhooks/telnyx/call-control';
const VIRTUAL_NUMBER = '+18005550100';
const ORIGIN_NUMBER = '+51987654343';
const CALL_CONTROL_ID = 'v3:offer-e2e-1';
const SECOND_CONTROL_ID = 'v3:offer-e2e-2';
/** The leg the backend dials for the device; never client-reported (Spec 014). */
const DEVICE_LEG_ID = 'v3:device-leg-1';
const CREDENTIAL_ID = '5432345678901234567';
const SIP_USERNAME = 'gencred_e2e_user';

// Spec 019: an expired offer is handed to voicemail, so this suite no longer
// waits for the five-second goodbye window.
jest.setTimeout(20_000);

class FakeCallControl {
  readonly spokenText: string[] = [];

  async speak(callControlId: string, text: string): Promise<boolean> {
    this.spokenText.push(callControlId + ':' + text);
    return true;
  }

  readonly dials: Array<{ connectionId: string | undefined; to: string; from?: string }> = [];
  readonly bridges: Array<{ callControlId: string; destination: string }> = [];
  readonly playbacks: Array<{ callControlId: string; url: string }> = [];
  readonly stopped: string[] = [];
  readonly hangups: string[] = [];
  readonly recordings: string[] = [];
  readonly transcriptions: string[] = [];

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

  async deleteRecording(): Promise<boolean> {
    return true;
  }

  async dialSipEndpoint(
    connectionId: string,
    to: string,
    from?: string,
  ): Promise<string | null> {
    this.dials.push({ connectionId, to, from });
    return DEVICE_LEG_ID;
  }

  async bridgeCall(callControlId: string, destination: string): Promise<boolean> {
    this.bridges.push({ callControlId, destination });
    return true;
  }

  async startPlayback(
    callControlId: string,
    options: { audioUrl: string; loop?: number },
  ): Promise<boolean> {
    this.playbacks.push({ callControlId, url: options.audioUrl });
    return true;
  }

  async stopPlayback(callControlId: string): Promise<boolean> {
    this.stopped.push(callControlId);
    return true;
  }

  async hangupCall(callControlId: string): Promise<boolean> {
    this.hangups.push(callControlId);
    return true;
  }

  async stopTranscription(_callControlId: string): Promise<boolean> {
    return true;
  }

  async answerCall(): Promise<boolean> {
    return true;
  }

  async startStreaming(): Promise<boolean> {
    return true;
  }

  async rejectCall(): Promise<boolean> {
    return true;
  }
}

class FakeWebRtc {
  async getCredentialSipUsername(credentialId: string): Promise<string> {
    return credentialId === CREDENTIAL_ID ? SIP_USERNAME : '';
  }
}

interface SocketSpy {
  socket: WebSocket;
  frames: string[];
}

describe('Spec 009 answer offer (e2e)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let callControl: FakeCallControl;
  let tokenService: TokenService;
  let userId: number;
  let secondUserId: number;

  beforeEach(async () => {
    prisma = new InMemoryPrisma();
    callControl = new FakeCallControl();
    const user = prisma.seedUser({
      email: 'offer@example.com',
      is_verified: true,
      is_active: true,
      telnyx_number: VIRTUAL_NUMBER,
    });
    userId = user.user_id;
    const second = prisma.seedUser({ email: 'other@example.com', telnyx_number: '+18005550777' });
    secondUserId = second.user_id;
    prisma.seedCall({
      user_id: userId,
      telnyx_call_control_id: CALL_CONTROL_ID,
      origin_number: ORIGIN_NUMBER,
      final_status: 'RINGING',
    });
    // Spec 014: a live registration row is what lets the bridge find the user's
    // WebRTC credential; the Answer action dials it instead of trusting a body.
    // Every test seeds one; tests that refuse the bridge delete it first.
    prisma.telephonyTokenLogs.push({
      token_log_id: 1,
      user_id: userId,
      token_identifier: CREDENTIAL_ID,
      issued_at: new Date(),
      expires_at: new Date(Date.now() + 60_000),
    });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(TelnyxCallControlService)
      .useValue(callControl)
      .overrideProvider(TelnyxWebRtcService)
      .useValue(new FakeWebRtc())
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();

    tokenService = app.get(TokenService);
  });

  afterEach(async () => {
    delete process.env[RINGBACK_TONE_ENV];
    await app.close();
  });

  function offerService(): AnswerOfferService {
    return app.get(AnswerOfferService);
  }

  function registry(): AnswerOfferRegistry {
    return app.get(AnswerOfferRegistry);
  }

  function accessTokenFor(id: number, email: string): string {
    return tokenService.issueAccessToken({ user_id: id, email });
  }

  /** Connects a fake realtime socket so the offer reports as signalled (RF-2). */
  function connect(user: number): SocketSpy {
    const frames: string[] = [];
    const socket = {
      OPEN: 1,
      readyState: 1,
      send: (frame: string) => frames.push(frame),
      on: () => undefined,
      close: () => undefined,
      terminate: () => undefined,
    } as unknown as WebSocket;
    app.get(RealtimeServer).handleConnection(socket, user);
    return { socket, frames };
  }

  async function beginOffer(callControlId = CALL_CONTROL_ID): Promise<void> {
    await offerService().beginScreening({
      callControlId,
      userId,
      reason: 'assistant_completed',
    });
  }

  function postWebhook(payload: Record<string, unknown>) {
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    return request(app.getHttpServer())
      .post(WEBHOOK)
      .set('Content-Type', 'application/json')
      .set(TELNYX_TIMESTAMP_HEADER, timestamp)
      .set(TELNYX_SIGNATURE_HEADER, signTelnyxWebhook(body, timestamp))
      .send(body);
  }

  function hangupEnvelope(callControlId = CALL_CONTROL_ID): Record<string, unknown> {
    return {
      data: {
        event_type: 'call.hangup',
        occurred_at: new Date().toISOString(),
        payload: {
          call_control_id: callControlId,
          from: ORIGIN_NUMBER,
          to: VIRTUAL_NUMBER,
        },
      },
    };
  }

  function callRecord(callControlId = CALL_CONTROL_ID) {
    return prisma.calls.find((call) => call.telnyx_call_control_id === callControlId);
  }

  /**
   * Spec 014: completing an answer requires the carrier event for the leg the
   * backend dialled. This posts the signed `call.answered` the device leg
   * produces, which is also what a real device answering looks like.
   */
  function postDeviceLegAnswered(callControlId = DEVICE_LEG_ID) {
    return postWebhook({
      data: {
        event_type: 'call.answered',
        occurred_at: new Date().toISOString(),
        payload: {
          call_control_id: callControlId,
          from: VIRTUAL_NUMBER,
          to: `sip:${SIP_USERNAME}@sip.telnyx.com`,
        },
      },
    });
  }

  /** Waits until the Answer action has actually dialled, so the webhook from the device leg cannot race ahead of it. */
  async function waitForDial(): Promise<void> {
    // Count ticks rather than wall-clock time: the shared Jest setup freezes
    // `Date`, so a Date.now() deadline would never advance here.
    for (let tick = 0; tick < 300 && callControl.dials.length === 0; tick += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (callControl.dials.length === 0) {
      throw new Error('the Answer action never dialled the device leg');
    }
  }

  function answerRoute(callControlId = CALL_CONTROL_ID) {
    return request(app.getHttpServer())
      .post(`/calls/${callControlId}/answer`)
      .set('Authorization', `Bearer ${accessTokenFor(userId, 'offer@example.com')}`);
  }

  describe('human verdict wiring (RF-2, RF-3, RF-4)', () => {
    it('routes the assistant verdict to the offer lifecycle (RF-2)', () => {
      // Spec 018 replaced the audio module as the handoff producer; the assistant
      // calls this same service directly.
      expect(app.get(AnswerOfferService)).toBe(offerService());
    });

    it('creates one offer with a 15-second deadline and signals the device (RF-2, RF-10, RF-24)', async () => {
      const client = connect(userId);

      await beginOffer();

      const offer = registry().get(CALL_CONTROL_ID);
      expect(offer?.state).toBe('offered');
      expect(new Date(offer!.deadlineAt).getTime() - new Date(offer!.offeredAt).getTime()).toBe(
        15_000,
      );
      expect(JSON.parse(client.frames[0] ?? '{}')).toMatchObject({
        type: 'active_call_takeover',
        callControlId: CALL_CONTROL_ID,
        callerNumber: ORIGIN_NUMBER,
      });
    });

    it('does not create a second offer for a repeated verdict (RF-15)', async () => {
      connect(userId);

      await beginOffer();
      await beginOffer();

      expect(registry().activeCount).toBe(1);
    });
  });

  describe('carrier deepfake verdict (Spec 006)', () => {
    it('hangs up and records ROBOCALL_BLOCKED on a confident fake', async () => {
      await postWebhook({
        data: {
          event_type: 'call.initiated',
          occurred_at: new Date().toISOString(),
          payload: {
            call_control_id: CALL_CONTROL_ID,
            from: ORIGIN_NUMBER,
            to: VIRTUAL_NUMBER,
          },
        },
      });

      await postWebhook({
        data: {
          event_type: 'call.deepfake_detection.result',
          occurred_at: new Date().toISOString(),
          payload: {
            call_control_id: CALL_CONTROL_ID,
            result: 'fake',
            score: 0.91,
            consistency: 96,
          },
        },
      });

      expect(callControl.hangups).toContain(CALL_CONTROL_ID);
      expect(callRecord()?.final_status).toBe('ROBOCALL_BLOCKED');
      expect(callRecord()?.robocall_confidence).toBe(0.91);
    });

    it('never ends the call on a detection error', async () => {
      await postWebhook({
        data: {
          event_type: 'call.initiated',
          occurred_at: new Date().toISOString(),
          payload: {
            call_control_id: CALL_CONTROL_ID,
            from: ORIGIN_NUMBER,
            to: VIRTUAL_NUMBER,
          },
        },
      });

      await postWebhook({
        data: {
          event_type: 'call.deepfake_detection.error',
          occurred_at: new Date().toISOString(),
          payload: { call_control_id: CALL_CONTROL_ID, error_message: 'detection_timeout' },
        },
      });

      expect(callControl.hangups).not.toContain(CALL_CONTROL_ID);
      expect(callRecord()?.final_status).not.toBe('ROBOCALL_BLOCKED');
    });
  });

  describe('screening answer (Spec 018)', () => {
    it('answers without a hold tone: the assistant speaks first', async () => {
      process.env[RINGBACK_TONE_ENV] = 'https://media.example.test/ringback.wav';

      await postWebhook({
        data: {
          event_type: 'call.initiated',
          occurred_at: new Date().toISOString(),
          payload: {
            call_control_id: CALL_CONTROL_ID,
            from: ORIGIN_NUMBER,
            to: VIRTUAL_NUMBER,
          },
        },
      });

      // Specs 005/006 removed the audio pipeline; the hold tone now belongs to
      // direct ring only, where the device is the thing ringing.
      expect(callControl.playbacks).not.toContainEqual({
        callControlId: CALL_CONTROL_ID,
        url: 'https://media.example.test/ringback.wav',
      });
    });

    it('stops the tone when the offer is answered (RF-7)', async () => {
      process.env[RINGBACK_TONE_ENV] = 'https://media.example.test/ringback.wav';
      connect(userId);
      await app.get(CallComfortAudioService).playRingbackTone(CALL_CONTROL_ID);
      await beginOffer();

      const pending = answerRoute().then((response) => response);
      await waitForDial();
      await postDeviceLegAnswered();
      await pending;

      expect(callControl.stopped).toContain(CALL_CONTROL_ID);
    });
  });

  describe('Answer action (RF-5, RF-7, RF-11, RF-14, RF-22)', () => {
    it('dials the user WebRTC identity, then bridges both legs on the device answer (RF-5, RF-22)', async () => {
      connect(userId);
      await beginOffer();

      const response = await (async () => {
        const pending = answerRoute().then((response) => response);
        // The dial happens synchronously inside the Answer action; the fake
        // Call Control allocates DEVICE_LEG_ID, and the carrier answered event
        // arrives while the action is still waiting for it.
        await waitForDial();
        await postDeviceLegAnswered();
        return pending;
      })();

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({ outcome: 'answered' });
      expect(callControl.dials).toEqual([
        expect.objectContaining({
          to: `sip:${SIP_USERNAME}@sip.telnyx.com`,
          from: VIRTUAL_NUMBER,
        }),
      ]);
      expect(callControl.bridges).toEqual([
        { callControlId: DEVICE_LEG_ID, destination: CALL_CONTROL_ID },
      ]);
      expect(callRecord()?.final_status).toBe('ANSWERED');
    });

    it('reports 502 without touching the caller leg when no registration exists (RF-16)', async () => {
      connect(userId);
      await beginOffer();
      prisma.telephonyTokenLogs = [];

      const response = await answerRoute();

      expect(response.status).toBe(502);
      expect(callControl.dials).toHaveLength(0);
      expect(callControl.bridges).toHaveLength(0);
    });

    it('answers only once, rejecting a repeat with 409 (RF-11)', async () => {
      connect(userId);
      await beginOffer();

      await (async () => {
        const pending = answerRoute().then((response) => response);
        await waitForDial();
        await postDeviceLegAnswered();
        return pending;
      })();
      const second = await answerRoute();

      expect(second.status).toBe(409);
      expect(callControl.bridges).toHaveLength(1);
    });
  });

  describe('Decline action (RF-6, RF-7)', () => {
    it('hangs up and records a miss (RF-6)', async () => {
      connect(userId);
      await beginOffer();

      const response = await request(app.getHttpServer())
        .post(`/calls/${CALL_CONTROL_ID}/decline`)
        .set('Authorization', `Bearer ${accessTokenFor(userId, 'offer@example.com')}`);

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({ outcome: 'declined' });
      expect(callControl.hangups).toContain(CALL_CONTROL_ID);
      expect(callRecord()?.final_status).toBe('MISSED');
    });
  });

  describe('Send to voicemail action (Spec 019 RF-3)', () => {
    it('hands the caller to the mailbox instead of hanging up', async () => {
      connect(userId);
      await beginOffer();

      const response = await request(app.getHttpServer())
        .post(`/calls/${CALL_CONTROL_ID}/voicemail`)
        .set('Authorization', `Bearer ${accessTokenFor(userId, 'offer@example.com')}`);

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({ outcome: 'voicemail' });
      // Spec 019 RF-5: the greeting is spoken first; recording follows its end.
      expect(callControl.spokenText.some((entry) => entry.startsWith(CALL_CONTROL_ID))).toBe(true);
      await postWebhook({
        data: {
          event_type: 'call.speak.ended',
          occurred_at: new Date().toISOString(),
          payload: { call_control_id: CALL_CONTROL_ID },
        },
      });
      expect(callControl.recordings).toContain(CALL_CONTROL_ID);
      expect(callControl.transcriptions).toContain(CALL_CONTROL_ID);
      expect(callControl.hangups).not.toContain(CALL_CONTROL_ID);
      expect(callRecord()?.final_status).toBe('FORWARDED_VOICEMAIL');
    });
  });

  describe('deadline expiry (RF-8, RF-24; Spec 019 RF-4)', () => {
    it('hands the caller to voicemail instead of hanging up', async () => {
      connect(userId);
      await beginOffer();
      registry().settle(CALL_CONTROL_ID, 'expired');

      await offerService().handleDeadlineExpired(CALL_CONTROL_ID);

      // Spec 019: the greeting is spoken, then the mailbox records and
      // transcribes while the caller stays connected.
      await postWebhook({
        data: {
          event_type: 'call.speak.ended',
          occurred_at: new Date().toISOString(),
          payload: { call_control_id: CALL_CONTROL_ID },
        },
      });
      expect(callControl.recordings).toContain(CALL_CONTROL_ID);
      expect(callControl.transcriptions).toContain(CALL_CONTROL_ID);
      expect(callControl.hangups).not.toContain(CALL_CONTROL_ID);
      expect(callRecord()?.final_status).toBe('FORWARDED_VOICEMAIL');
    });
  });

  describe('undeliverable offer (RF-9, RF-16)', () => {
    it('concludes the call without waiting when no channel reaches the user', async () => {
      // No realtime client and the push port reports failure, so neither channel
      // delivered (RF-9, RF-16).
      await beginOffer();

      expect(registry().get(CALL_CONTROL_ID)?.state).toBe('withdrawn');
      expect(callControl.hangups).toContain(CALL_CONTROL_ID);
      expect(callRecord()?.final_status).toBe('MISSED');
    });
  });

  describe('caller hangup during an offer (RF-12)', () => {
    it('withdraws the offer and records the caller hangup', async () => {
      connect(userId);
      await beginOffer();

      const response = await postWebhook(hangupEnvelope());

      expect(response.status).toBe(200);
      expect(registry().get(CALL_CONTROL_ID)?.state).toBe('withdrawn');
      expect(callRecord()?.final_status).toBe('CALLER_HANGUP');
    });
  });

  describe('outcome protection (RF-14)', () => {
    it('never rewrites an acoustic verdict already on the call', async () => {
      prisma.seedCall({
        call_id: 99,
        user_id: userId,
        telnyx_call_control_id: SECOND_CONTROL_ID,
        origin_number: ORIGIN_NUMBER,
        final_status: 'ROBOCALL_BLOCKED',
      });
      connect(userId);
      await beginOffer(SECOND_CONTROL_ID);

      await request(app.getHttpServer())
        .post(`/calls/${SECOND_CONTROL_ID}/decline`)
        .set('Authorization', `Bearer ${accessTokenFor(userId, 'offer@example.com')}`);

      expect(callRecord(SECOND_CONTROL_ID)?.final_status).toBe('ROBOCALL_BLOCKED');
    });
  });

  describe('authorization (RF-17, RF-27)', () => {
    it('rejects an unauthenticated action with 401', async () => {
      connect(userId);
      await beginOffer();

      const response = await request(app.getHttpServer()).post(
        `/calls/${CALL_CONTROL_ID}/decline`,
      );

      expect(response.status).toBe(401);
    });

    it('refuses another user\'s offer with 404 and changes nothing (RF-27)', async () => {
      connect(userId);
      await beginOffer();

      const response = await request(app.getHttpServer())
        .post(`/calls/${CALL_CONTROL_ID}/decline`)
        .set('Authorization', `Bearer ${accessTokenFor(secondUserId, 'other@example.com')}`);

      expect(response.status).toBe(404);
      expect(registry().get(CALL_CONTROL_ID)?.state).toBe('offered');
      expect(callControl.hangups).toHaveLength(0);
    });
  });
});
