// Must be imported before AppModule: it seeds JWT_SECRET and the Telnyx vars.
import '../support/telnyx-webhook-key';
import '../support/test-env';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';

import { AppModule } from '../../src/app.module';
import { VALIDATION_PIPE_OPTIONS } from '../../src/common/validation-pipe.options';
import { PrismaService } from '../../src/prisma/prisma.service';
import {
  CALL_ALERT_PORT,
  ROBOCALL_HANDOFF_PORT,
  SILENCE_THRESHOLD_MS,
  SilenceDetectionService,
} from '../../src/modules/audio/services/silence-detection.service';
import type {
  CallAlertPort,
  IncomingCallAlert,
  RobocallHandoffPort,
  SpeechHandoff,
} from '../../src/modules/audio/services/silence-detection.ports';
import { CallStreamingService } from '../../src/modules/telephony/services/call-streaming.service';
import type { MediaSocket } from '../../src/modules/telephony/services/call-streaming.service';
import { TelnyxCallControlService } from '../../src/modules/telephony/services/telnyx-call-control.service';
import { silenceFrame, speechFrame } from '../../src/modules/audio/services/vad-processor.service';
import { InMemoryPrisma } from '../support/in-memory-prisma';
import { signTelnyxWebhook } from '../support/telnyx-webhook-key';

/**
 * Spec 005 integration suite (RF-1 through RF-13).
 *
 * Drives the whole path over the real HTTP stack: a signed `call.initiated`
 * webhook is ingested, the call is answered and streamed, audio frames are pushed
 * down the media transport, and the silence gate decides. PostgreSQL, the Telnyx
 * Call Control API, the user alert channel, and robocall analysis are the only
 * boundaries replaced.
 *
 * Unlike the unit suite, the silence budget is measured with **real** timers
 * rather than fake ones. Faking timers here would mean stubbing the very clock the
 * requirement is written against, and a green test would prove nothing about
 * elapsed time. The cost is that this file waits out the whole
 * {@link SILENCE_THRESHOLD_MS} for the termination assertions, which is an
 * acceptable trade for an end-to-end guarantee.
 */

const WEBHOOK = '/webhooks/telnyx/call-control';
const CALL_CONTROL_ID = 'v3:audio-e2e-1';
const VIRTUAL_NUMBER = '+18005550100';
const ORIGIN_NUMBER = '+51999999999';
const SAMPLE_RATE = 16000;

/** Comfortably past the silence threshold (RF-10). */
const SETTLE_MS = SILENCE_THRESHOLD_MS + 600;

// Real timers, and a budget that is now 10 s for manual on-device testing, so
// the default 5 s per-test timeout no longer covers a termination assertion.
jest.setTimeout(SILENCE_THRESHOLD_MS + 20_000);

class FakeCallControl {
  readonly answers: string[] = [];
  readonly streams: Array<{ callControlId: string; url: string }> = [];
  readonly hangups: string[] = [];

  async answerCall(callControlId: string): Promise<boolean> {
    this.answers.push(callControlId);
    return true;
  }

  async startStreaming(callControlId: string, streamUrl: string): Promise<boolean> {
    this.streams.push({ callControlId, url: streamUrl });
    return true;
  }

  async hangupCall(callControlId: string): Promise<boolean> {
    this.hangups.push(callControlId);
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
}

class RecordingAlert implements CallAlertPort {
  readonly calls: IncomingCallAlert[] = [];

  async notifyIncomingCall(params: IncomingCallAlert): Promise<void> {
    this.calls.push(params);
  }
}

class RecordingHandoff implements RobocallHandoffPort {
  readonly calls: SpeechHandoff[] = [];

  async analyzeSpeech(handoff: SpeechHandoff): Promise<void> {
    this.calls.push(handoff);
  }
}

class FakeMediaSocket implements MediaSocket {
  private handler: ((data: Buffer | string) => void) | null = null;

  send(): void {}

  close(): void {}

  onMessage(handler: (data: Buffer | string) => void): void {
    this.handler = handler;
  }

  /** Simulates Telnyx pushing a media chunk. */
  push(data: Buffer): void {
    this.handler?.(data);
  }
}

function envelope(eventType: string, callControlId = CALL_CONTROL_ID) {
  return {
    data: {
      record_type: 'event',
      event_type: eventType,
      occurred_at: '2026-10-02T12:00:00.000Z',
      payload: {
        call_control_id: callControlId,
        from: ORIGIN_NUMBER,
        to: VIRTUAL_NUMBER,
        start_time: '2026-10-02T12:00:00.000Z',
      },
    },
  };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Spec 005 silence detection (e2e)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let callControl: FakeCallControl;
  let alert: RecordingAlert;
  let handoff: RecordingHandoff;
  let streaming: CallStreamingService;
  let socket: FakeMediaSocket;

  beforeEach(async () => {
    prisma = new InMemoryPrisma();
    callControl = new FakeCallControl();
    alert = new RecordingAlert();
    handoff = new RecordingHandoff();
    prisma.seedUser({
      email: 'audio@example.com',
      is_verified: true,
      is_active: true,
      telnyx_number: VIRTUAL_NUMBER,
    });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(TelnyxCallControlService)
      .useValue(callControl)
      .overrideProvider(CALL_ALERT_PORT)
      .useValue(alert)
      .overrideProvider(ROBOCALL_HANDOFF_PORT)
      .useValue(handoff)
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();

    streaming = app.get(CallStreamingService);
    socket = new FakeMediaSocket();
  });

  afterEach(async () => {
    await app.get(SilenceDetectionService).disposeAll();
    await app.close();
  });

  function postWebhook(payload: Record<string, unknown>) {
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    return request(app.getHttpServer())
      .post(WEBHOOK)
      .set('Content-Type', 'application/json')
      .set('telnyx-timestamp', timestamp)
      .set('telnyx-signature-ed25519', signTelnyxWebhook(body, timestamp))
      .send(body);
  }

  /** Answers and streams the call, then binds the fake media transport. */
  async function startCall(): Promise<void> {
    const response = await postWebhook(envelope('call.initiated'));
    expect(response.status).toBe(200);
    streaming.attachSocket(CALL_CONTROL_ID, socket);
  }

  function feedSilence(frames: number): void {
    for (let i = 0; i < frames; i += 1) {
      socket.push(silenceFrame(SAMPLE_RATE));
    }
  }

  function feedSpeech(frames: number): void {
    for (let i = 0; i < frames; i += 1) {
      socket.push(speechFrame(SAMPLE_RATE));
    }
  }

  describe('answer and capture (RF-1, RF-11)', () => {
    it('answers the call and starts streaming after ingesting it', async () => {
      await startCall();

      expect(prisma.calls).toHaveLength(1);
      expect(callControl.answers).toEqual([CALL_CONTROL_ID]);
      expect(callControl.streams).toHaveLength(1);
      expect(callControl.streams[0].callControlId).toBe(CALL_CONTROL_ID);
    });

    it('never answers a call to an unassigned number (Spec 004 RF-8 preserved)', async () => {
      const payload = envelope('call.initiated', 'v3:audio-e2e-unassigned');
      // Point the call at a number no user holds.
      payload.data.payload.to = '+18005550999';

      const response = await postWebhook(payload);

      expect(response.status).toBe(200);
      expect(prisma.calls).toHaveLength(0);
      // Answering here would ring a phone for a destination we do not own.
      expect(callControl.answers).toEqual([]);
      expect(callControl.streams).toHaveLength(0);
    });
  });

  describe('silent dial termination (RF-3, RF-4, RF-5, RF-10)', () => {
    it('hangs up a silent call once 2.5 s elapse and records PHANTOM_SILENCE', async () => {
      await startCall();
      feedSilence(125);

      await wait(SETTLE_MS);

      expect(callControl.hangups).toEqual([CALL_CONTROL_ID]);
      expect(prisma.calls[0].final_status).toBe('PHANTOM_SILENCE');
      expect(prisma.calls[0].ended_at).toBeInstanceOf(Date);
    });

    it('records a duration no greater than 3 seconds (completion criteria)', async () => {
      await startCall();
      feedSilence(125);

      await wait(SETTLE_MS);

      expect(prisma.calls[0].duration_seconds).toBeLessThanOrEqual(3);
    });

    it('sends no alert and no robocall handoff (RF-5)', async () => {
      await startCall();
      feedSilence(125);

      await wait(SETTLE_MS);

      expect(alert.calls).toHaveLength(0);
      expect(handoff.calls).toHaveLength(0);
    });

    it('does not hang up before the threshold', async () => {
      await startCall();
      feedSilence(125);

      await wait(1200);

      expect(callControl.hangups).toHaveLength(0);
      expect(prisma.calls[0].final_status).toBe('RINGING');
    });

    it('terminates a call whose media never arrives (RF-7)', async () => {
      await startCall();

      await wait(SETTLE_MS);

      expect(callControl.hangups).toEqual([CALL_CONTROL_ID]);
      expect(prisma.calls[0].final_status).toBe('PHANTOM_SILENCE');
    });
  });

  describe('speech handoff (RF-6)', () => {
    it('preserves a call that speaks and hands the buffer to robocall analysis', async () => {
      await startCall();
      feedSilence(10);
      feedSpeech(10);

      expect(handoff.calls).toHaveLength(1);
      expect(handoff.calls[0].callControlId).toBe(CALL_CONTROL_ID);
      expect(handoff.calls[0].audioFrames.length).toBeGreaterThan(0);

      // Past the threshold, a screened call is never hung up by this gate.
      await wait(SETTLE_MS);
      expect(callControl.hangups).toHaveLength(0);
    });

    it('does not alert the user: the caller may still be a recording (Spec 006 RF-5)', async () => {
      await startCall();
      feedSilence(10);
      feedSpeech(10);

      // Spec 005's gate cannot tell a person from a recording, so it hands over
      // without notifying. Alerting here would ring the phone for every robocall
      // that reaches the acoustic stage, which Spec 006 RF-5 forbids; the alert
      // moved to the end of that stage.
      expect(alert.calls).toHaveLength(0);
    });
  });

  describe('caller disconnect (RF-8)', () => {
    it('records CALLER_ABANDONED and never a phantom hangup', async () => {
      await startCall();
      feedSilence(10);

      await postWebhook(envelope('call.hangup'));

      expect(prisma.calls[0].final_status).toBe('CALLER_ABANDONED');
      await wait(SETTLE_MS);
      expect(callControl.hangups).toHaveLength(0);
      expect(alert.calls).toHaveLength(0);
    });

    it('is not relabelled COMPLETED by its own hangup webhook', async () => {
      await startCall();
      feedSilence(10);

      await postWebhook(envelope('call.hangup'));

      // The gate records CALLER_ABANDONED; the subsequent Telnyx hangup handler
      // must leave that verdict alone (Spec 004 RF-10 immutability).
      expect(prisma.calls[0].final_status).toBe('CALLER_ABANDONED');
    });
  });

  describe('history presentation (RF-13)', () => {
    it('labels a silent call in Spanish without changing the stored status', async () => {
      const { callStatusLabel } = await import('@moshimoshi/shared');

      await startCall();
      feedSilence(125);
      await wait(SETTLE_MS);

      expect(prisma.calls[0].final_status).toBe('PHANTOM_SILENCE');
      expect(callStatusLabel('PHANTOM_SILENCE')).toBe('Llamada silenciosa / fantasma');
      expect(callStatusLabel('CALLER_ABANDONED')).toBe('Llamada abandonada');
    });
  });
});
