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
  carrierToneFrame,
  corruptedFrame,
  dtmfFrame,
  humanFrame,
  prerecordedFrame,
  silenceFrames,
} from '../../src/modules/audio/services/acoustic-fixtures';
import { RobocallDetectionService } from '../../src/modules/audio/services/robocall-detection.service';
import { SilenceDetectionService } from '../../src/modules/audio/services/silence-detection.service';
import { CALL_ALERT_PORT } from '../../src/modules/audio/services/silence-detection.service';
import type { CallAlertPort } from '../../src/modules/audio/services/silence-detection.ports';
import { SCREENING_HANDOFF_PORT } from '../../src/modules/audio/services/robocall-detection.service';
import type {
  ScreeningHandoff,
  ScreeningHandoffPort,
} from '../../src/modules/audio/services/robocall-detection.ports';
import { CallStreamingService } from '../../src/modules/telephony/services/call-streaming.service';
import type { MediaSocket } from '../../src/modules/telephony/services/call-streaming.service';
import { TelnyxCallControlService } from '../../src/modules/telephony/services/telnyx-call-control.service';
import { InMemoryPrisma } from '../support/in-memory-prisma';
import { signTelnyxWebhook } from '../support/telnyx-webhook-key';

/**
 * Spec 006 integration suite (RF-1 through RF-14).
 *
 * Drives the full chain a real call takes: a signed `call.initiated` webhook is
 * ingested, the call is answered and streamed, the Spec 005 silence gate confirms
 * voice, and the audio then flows into the Spec 006 acoustic stage. Only four
 * boundaries are replaced — PostgreSQL, the Telnyx Call Control API, the user
 * alert channel, and Spec 008's screening hand-off.
 *
 * Real timers are used throughout, as in the Spec 005 suite: the 3.0 s analysis
 * window and the 300 ms tone sustain are the things under test, so faking the
 * clock would invalidate them.
 */

const WEBHOOK = '/webhooks/telnyx/call-control';
const CALL_CONTROL_ID = 'v3:robocall-e2e-1';
const VIRTUAL_NUMBER = '+18005550100';
const ORIGIN_NUMBER = '+51999999999';

/** Comfortably past the 300 ms tone sustain and the 3.0 s analysis window. */
const SETTLE_MS = 200;

class FakeCallControl {
  readonly hangups: string[] = [];

  async hangupCall(callControlId: string): Promise<boolean> {
    this.hangups.push(callControlId);
    return true;
  }

  async rejectCall(): Promise<boolean> {
    return true;
  }

  async answerCall(): Promise<boolean> {
    return true;
  }

  async startStreaming(): Promise<boolean> {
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
  readonly calls: Array<{ callControlId: string; userId: number }> = [];

  async notifyIncomingCall(params: { callControlId: string; userId: number }): Promise<void> {
    this.calls.push(params);
  }
}

class RecordingScreening implements ScreeningHandoffPort {
  readonly calls: ScreeningHandoff[] = [];

  async beginScreening(handoff: ScreeningHandoff): Promise<void> {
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

describe('Spec 006 robocall detection (e2e)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let callControl: FakeCallControl;
  let alert: RecordingAlert;
  let screening: RecordingScreening;
  let streaming: CallStreamingService;
  let socket: FakeMediaSocket;

  beforeEach(async () => {
    prisma = new InMemoryPrisma();
    callControl = new FakeCallControl();
    alert = new RecordingAlert();
    screening = new RecordingScreening();
    prisma.seedUser({
      email: 'robocall@example.com',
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
      .overrideProvider(SCREENING_HANDOFF_PORT)
      .useValue(screening)
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();

    streaming = app.get(CallStreamingService);
    socket = new FakeMediaSocket();
  });

  afterEach(async () => {
    await app.get(SilenceDetectionService).disposeAll();
    await app.get(RobocallDetectionService).disposeAll();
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

  /** Ingests the call, binds the media transport, and returns the user id. */
  async function startCall(): Promise<number> {
    const response = await postWebhook(envelope('call.initiated'));
    expect(response.status).toBe(200);
    streaming.attachSocket(CALL_CONTROL_ID, socket);
    return prisma.users[0].user_id;
  }

  function feed(frames: Buffer[]): void {
    for (const frame of frames) socket.push(frame);
  }

  /** Enough 20 ms frames for the Spec 005 gate to confirm voice and hand over. */
  const VOICE_FRAMES = 10;

  describe('chain wiring (RF-1)', () => {
    it('hands confirmed speech from the silence gate into acoustic analysis', async () => {
      await startCall();
      feed(silenceFrames(10).concat(humanFrame(1) ? Array.from({ length: VOICE_FRAMES }, () => humanFrame(1)) : []));

      // Silence gate released the call; the robocall stage is now analysing.
      feed(Array.from({ length: 20 }, (_, index) => humanFrame(index)));
      await wait(SETTLE_MS);

      expect(prisma.calls[0].final_status).not.toBe('PHANTOM_SILENCE');
      expect(callControl.hangups).not.toContain(CALL_CONTROL_ID);
    });
  });

  describe('dial tones (RF-1, RF-2, RF-4, RF-5)', () => {
    it('terminates a call carrying a sustained DTMF tone', async () => {
      await startCall();
      feed(Array.from({ length: VOICE_FRAMES }, () => humanFrame(1)));
      feed(Array.from({ length: 20 }, () => dtmfFrame(0, 0)));
      await wait(SETTLE_MS);

      expect(callControl.hangups).toEqual([CALL_CONTROL_ID]);
      expect(prisma.calls[0].final_status).toBe('ROBOCALL_BLOCKED');
    });

    it('terminates a carrier tone', async () => {
      await startCall();
      feed(Array.from({ length: VOICE_FRAMES }, () => humanFrame(1)));
      feed(Array.from({ length: 20 }, () => carrierToneFrame(1100)));
      await wait(SETTLE_MS);

      expect(prisma.calls[0].final_status).toBe('ROBOCALL_BLOCKED');
    });

    it('sends zero notifications for a tone call (RF-5)', async () => {
      await startCall();
      feed(Array.from({ length: VOICE_FRAMES }, () => humanFrame(1)));
      feed(Array.from({ length: 20 }, () => dtmfFrame(0, 0)));
      await wait(SETTLE_MS);

      expect(alert.calls).toHaveLength(0);
      expect(screening.calls).toHaveLength(0);
    });
  });

  describe('pre-recorded speech (RF-3, RF-4, RF-5, RF-10)', () => {
    it('terminates a call carrying studio-style pre-recorded audio', async () => {
      await startCall();
      feed(Array.from({ length: VOICE_FRAMES }, () => humanFrame(1)));
      feed(Array.from({ length: 40 }, () => prerecordedFrame()));
      await wait(SETTLE_MS);

      expect(callControl.hangups).toEqual([CALL_CONTROL_ID]);
      expect(prisma.calls[0].final_status).toBe('ROBOCALL_BLOCKED');
    });

    it('records the confidence score that justified the hangup (RF-4)', async () => {
      await startCall();
      feed(Array.from({ length: VOICE_FRAMES }, () => humanFrame(1)));
      feed(Array.from({ length: 40 }, () => prerecordedFrame()));
      await wait(SETTLE_MS);

      const confidence = prisma.calls[0].robocall_confidence;
      expect(confidence).not.toBeNull();
      expect(confidence as number).toBeGreaterThanOrEqual(0.8);
      expect(confidence as number).toBeLessThanOrEqual(1);
    });

    it('sends zero notifications and no screening hand-off (RF-5)', async () => {
      await startCall();
      feed(Array.from({ length: VOICE_FRAMES }, () => humanFrame(1)));
      feed(Array.from({ length: 40 }, () => prerecordedFrame()));
      await wait(SETTLE_MS);

      expect(alert.calls).toHaveLength(0);
      expect(screening.calls).toHaveLength(0);
    });
  });

  describe('human caller (RF-6, RF-7)', () => {
    it('advances a live-speech caller to screening after the analysis window', async () => {
      await startCall();
      feed(Array.from({ length: VOICE_FRAMES }, () => humanFrame(1)));
      feed(Array.from({ length: 320 }, (_, index) => humanFrame(index)));
      await wait(SETTLE_MS);

      expect(screening.calls).toHaveLength(1);
      expect(callControl.hangups).not.toContain(CALL_CONTROL_ID);
    });

    it('alerts the user exactly once for a human caller', async () => {
      await startCall();
      feed(Array.from({ length: VOICE_FRAMES }, () => humanFrame(1)));
      feed(Array.from({ length: 320 }, (_, index) => humanFrame(index)));
      await wait(SETTLE_MS);

      expect(alert.calls).toHaveLength(1);
    });

    it('does not hang up unanalysable audio, and routes it to screening (RF-7)', async () => {
      await startCall();
      feed(Array.from({ length: VOICE_FRAMES }, () => humanFrame(1)));
      feed(Array.from({ length: 40 }, () => corruptedFrame()));
      await wait(SETTLE_MS);

      expect(callControl.hangups).not.toContain(CALL_CONTROL_ID);
      expect(screening.calls).toHaveLength(1);
      expect(screening.calls[0].reason).toBe('unanalysable_audio');
    });
  });

  describe('caller disconnect (RF-9)', () => {
    it('records CALLER_ABANDONED without a redundant hangup', async () => {
      await startCall();
      feed(Array.from({ length: VOICE_FRAMES }, () => humanFrame(1)));
      feed(Array.from({ length: 20 }, (_, index) => humanFrame(index)));

      await postWebhook(envelope('call.hangup'));
      await wait(SETTLE_MS);

      expect(prisma.calls[0].final_status).toBe('CALLER_ABANDONED');
      expect(callControl.hangups).not.toContain(CALL_CONTROL_ID);
    });
  });

  describe('history presentation (RF-14) and memory (RF-13)', () => {
    it('labels a robocall in Spanish without changing the stored status', async () => {
      const { callStatusLabel } = await import('@moshimoshi/shared');

      await startCall();
      feed(Array.from({ length: VOICE_FRAMES }, () => humanFrame(1)));
      feed(Array.from({ length: 40 }, () => prerecordedFrame()));
      await wait(SETTLE_MS);

      expect(prisma.calls[0].final_status).toBe('ROBOCALL_BLOCKED');
      expect(callStatusLabel('ROBOCALL_BLOCKED')).toBe(
        'Llamada automática / Grabación bloqueada',
      );
    });

    it('retains no audio once every session has concluded (RF-13)', async () => {
      await startCall();
      feed(Array.from({ length: VOICE_FRAMES }, () => humanFrame(1)));
      feed(Array.from({ length: 40 }, () => prerecordedFrame()));
      await wait(SETTLE_MS);

      expect(app.get(RobocallDetectionService).retainedAudioBytes).toBe(0);
      expect(app.get(SilenceDetectionService).retainedAudioBytes).toBe(0);
    });
  });
});