// Must be imported before AppModule: it seeds JWT_SECRET and the Telnyx vars.
import '../support/telnyx-webhook-key';
import '../support/test-env';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';

import { AppModule } from '../../src/app.module';
import { VALIDATION_PIPE_OPTIONS } from '../../src/common/validation-pipe.options';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PersonalListSignalingFilterService } from '../../src/modules/filtering/services/personal-list-signaling-filter.service';
import { TelnyxCallControlService } from '../../src/modules/telephony/services/telnyx-call-control.service';
import { TelnyxWebRtcService } from '../../src/modules/telephony/services/telnyx-webrtc.service';
import { TokenService } from '../../src/modules/auth/services/token.service';
import { InMemoryPrisma } from '../support/in-memory-prisma';
import { signTelnyxWebhook } from '../support/telnyx-webhook-key';

/**
 * Spec 017 Task 1 integration suite: direct reception at signalling.
 *
 * Drives a real signed `call.initiated` webhook through the allow verdict and
 * asserts that the cloud rings the device instead of starting the assistant: the
 * caller is answered, the ringback plays, the device leg is dialled against the
 * user's registered identity, and the bridge happens when that leg answers.
 *
 * Only PostgreSQL, Telnyx and the personal-list lookup are replaced; the webhook
 * guard, the routing, the direct-reception service and the bridge correlation are
 * the production ones.
 */

const WEBHOOK = '/webhooks/telnyx/call-control';
const VIRTUAL_NUMBER = '+18005550100';
const WHITELISTED_ORIGIN = '+51987654321';
const CALLER_LEG_ID = 'v3:direct-e2e-caller';
const DEVICE_LEG_ID = 'v3:direct-e2e-device';
const SIP_USERNAME = 'gencred_direct_e2e';

class FakeCallControl {
  readonly spokenText: string[] = [];

  async speak(callControlId: string, text: string): Promise<boolean> {
    this.spokenText.push(callControlId + ':' + text);
    return true;
  }

  readonly answers: string[] = [];
  readonly hangups: string[] = [];
  readonly playbacks: string[] = [];
  readonly dials: Array<{ connectionId: string; to: string; from?: string }> = [];
  readonly bridges: Array<{ deviceLegId: string; callerLegId: string }> = [];
  readonly recordings: string[] = [];
  readonly transcriptions: string[] = [];
  dialResult: string | null = DEVICE_LEG_ID;

  async answerCall(callControlId: string): Promise<boolean> {
    this.answers.push(callControlId);
    return true;
  }

  async hangupCall(callControlId: string): Promise<boolean> {
    this.hangups.push(callControlId);
    return true;
  }

  async startPlayback(callControlId: string): Promise<boolean> {
    this.playbacks.push(callControlId);
    return true;
  }

  async stopPlayback(): Promise<boolean> {
    return true;
  }

  async dialSipEndpoint(
    connectionId: string,
    to: string,
    from?: string,
  ): Promise<string | null> {
    this.dials.push({ connectionId, to, from });
    return this.dialResult;
  }

  async bridgeCall(deviceLegId: string, callerLegId: string): Promise<boolean> {
    this.bridges.push({ deviceLegId, callerLegId });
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

  async deleteRecording(): Promise<boolean> {
    return true;
  }
}

function envelope(eventType: string, payload: Record<string, unknown>) {
  return {
    data: {
      record_type: 'event',
      event_type: eventType,
      occurred_at: '2026-10-28T12:00:00.000Z',
      payload,
    },
  };
}

function initiated(callControlId: string, from: string) {
  return envelope('call.initiated', {
    call_control_id: callControlId,
    from,
    to: VIRTUAL_NUMBER,
    start_time: '2026-10-28T12:00:00.000Z',
  });
}

describe('Spec 017 direct reception (e2e)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let callControl: FakeCallControl;

  beforeEach(async () => {
    prisma = new InMemoryPrisma();
    callControl = new FakeCallControl();

    const user = prisma.seedUser({
      email: 'direct@example.com',
      is_verified: true,
      is_active: true,
      telnyx_number: VIRTUAL_NUMBER,
    });
    prisma.telephonyTokenLogs.push({
      token_log_id: 1,
      user_id: user.user_id,
      token_identifier: 'cred-1',
      issued_at: new Date(),
      expires_at: new Date(Date.now() + 60 * 60_000),
    });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(TelnyxCallControlService)
      .useValue(callControl)
      .overrideProvider(TelnyxWebRtcService)
      .useValue({ getCredentialSipUsername: jest.fn().mockResolvedValue(SIP_USERNAME) })
      // The keyed-hash path has its own suite; here the allow verdict is the input.
      .overrideProvider(PersonalListSignalingFilterService)
      .useValue({
        evaluate: jest.fn().mockResolvedValue({ verdict: 'ALLOW' }),
        record: jest.fn().mockResolvedValue(undefined),
      })
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  function api() {
    return request(app.getHttpServer());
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

  /** The direct reception is fire-and-forget, so the dial lands a few ticks later. */
  async function waitForDial(): Promise<void> {
    for (let attempt = 0; attempt < 50 && callControl.dials.length === 0; attempt += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /** Polls a fire-and-forget side effect without depending on `expect.poll`. */
  async function waitFor<T>(read: () => T, ready: (value: T) => boolean, label: string): Promise<T> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const value = read();
      if (ready(value)) {
        return value;
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error(`timed out waiting for ${label}`);
  }

  it('answers the caller, plays ringback and dials the device without screening (RF-1, RF-4)', async () => {
    await postWebhook(initiated(CALLER_LEG_ID, WHITELISTED_ORIGIN));
    await waitForDial();

    expect(callControl.answers).toContain(CALLER_LEG_ID);
    expect(callControl.playbacks).toContain(CALLER_LEG_ID);
    expect(callControl.dials).toEqual([
      {
        connectionId: expect.any(String),
        to: `sip:${SIP_USERNAME}@sip.telnyx.com`,
        from: VIRTUAL_NUMBER,
      },
    ]);
    // RF-1: the assistant never runs for a directly received call.
    expect(callControl.transcriptions).toEqual([]);
    expect(callControl.recordings).toEqual([]);
  });

  it('bridges the caller onto the device leg when it answers (RF-5)', async () => {    await postWebhook(initiated(CALLER_LEG_ID, WHITELISTED_ORIGIN));
    await waitForDial();

    await postWebhook(envelope('call.answered', { call_control_id: DEVICE_LEG_ID }));

    await waitFor(() => callControl.bridges.length, (length) => length === 1, 'the bridge');
    expect(callControl.bridges[0]).toEqual({
      deviceLegId: DEVICE_LEG_ID,
      callerLegId: CALLER_LEG_ID,
    });
    expect(prisma.calls[0].final_status).toBe('ANSWERED');
  });

  it('hands the caller to the mailbox when the dial cannot be placed (RF-12)', async () => {
    callControl.dialResult = null;

    await postWebhook(initiated(CALLER_LEG_ID, WHITELISTED_ORIGIN));
    await waitForDial();

    // Spec 019 RF-5: the mailbox speaks first, and recording starts when that
    // greeting ends, so the caller is never recorded over the prompt.
    await waitFor(
      () => callControl.spokenText,
      (texts) => texts.some((entry) => entry.startsWith(CALLER_LEG_ID)),
      'the mailbox greeting',
    );
    await postWebhook(
      envelope('call.speak.ended', { call_control_id: CALLER_LEG_ID }),
    );

    await waitFor(
      () => callControl.recordings,
      (recordings) => recordings.includes(CALLER_LEG_ID),
      'the mailbox recording',
    );
    expect(callControl.transcriptions).toContain(CALLER_LEG_ID);
    // ...and the caller is never hung up: they still have a message to leave.
    expect(callControl.hangups).not.toContain(CALLER_LEG_ID);
  });

  it('tells the owner who is ringing, and refuses an unknown leg (RF-2)', async () => {
    await postWebhook(initiated(CALLER_LEG_ID, WHITELISTED_ORIGIN));
    await waitForDial();

    const user = prisma.users[0];
    const token = app.get(TokenService).issueAccessToken({
      user_id: user.user_id,
      email: user.email,
    });
    const response = await api()
      .get(`/calls/ringing/${DEVICE_LEG_ID}`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    // The invite only knows the device leg; the caller's number comes from here.
    expect(response.body.data).toMatchObject({
      callerCallControlId: CALLER_LEG_ID,
      callerNumber: WHITELISTED_ORIGIN,
    });

    const unknown = await api()
      .get('/calls/ringing/v3:not-ours')
      .set('Authorization', `Bearer ${token}`);
    expect(unknown.status).toBe(404);
  });

  it('stops a ringing device leg when the caller gives up (RF-14)', async () => {    await postWebhook(initiated(CALLER_LEG_ID, WHITELISTED_ORIGIN));
    await waitForDial();

    await postWebhook(envelope('call.hangup', { call_control_id: CALLER_LEG_ID }));

    await waitFor(
      () => callControl.hangups,
      (hangups) => hangups.includes(DEVICE_LEG_ID),
      'the ringing leg to end',
    );
  });
});
