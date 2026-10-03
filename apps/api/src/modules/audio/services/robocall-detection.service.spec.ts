import { EventEmitter } from 'node:events';

import {
  CALL_FRAME_EVENT,
  CALL_STREAM_ENDED_EVENT,
  CALL_STREAM_STARTED_EVENT,
} from '../../telephony/services/call-streaming.service';
import {
  carrierToneFrame,
  corruptedFrame,
  dtmfFrame,
  humanFrame,
  prerecordedFrame,
  silenceFrames,
} from './acoustic-fixtures';
import {
  MAX_ANALYSIS_SPEECH_MS,
  ROBOCALL_BLOCKED_STATUS,
  RobocallDetectionService,
} from './robocall-detection.service';
import type { CallAlertPort } from './silence-detection.ports';
import type {
  ScreeningHandoff,
  ScreeningHandoffPort,
} from './robocall-detection.ports';

const CALL_A = 'v3:rob-a';
const USER_A = 1;

class FakeStreamBus extends EventEmitter {}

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

function makeCallRow(callId: number, userId: number, controlId: string) {
  return {
    call_id: callId,
    user_id: userId,
    telnyx_call_control_id: controlId,
    origin_number: '+51999999999',
    started_at: new Date(),
    ended_at: null,
    duration_seconds: 0,
    final_status: 'ANSWERED',
    calculated_risk_level: 0,
  };
}

interface UpdateArgs {
  where: { call_id: number };
  data: Record<string, unknown>;
}

function harness(): {
  service: RobocallDetectionService;
  bus: FakeStreamBus;
  callControl: { hangupCall: jest.Mock };
  alert: RecordingAlert;
  screening: RecordingScreening;
  updates: jest.Mock;
} {
  const bus = new FakeStreamBus();
  const callControl = { hangupCall: jest.fn().mockResolvedValue(true) };
  const alert = new RecordingAlert();
  const screening = new RecordingScreening();
  const rows = new Map<string, ReturnType<typeof makeCallRow>>();
  rows.set(CALL_A, makeCallRow(20, USER_A, CALL_A));

  const updates = jest.fn(async (args: UpdateArgs) => {
    const row = [...rows.values()].find((entry) => entry.call_id === args.where.call_id);
    if (!row) throw new Error('call not found');
    Object.assign(row, args.data);
    return { ...row };
  });

  const prisma = {
    call: {
      findUnique: jest.fn(async (args: { where: { telnyx_call_control_id: string } }) => {
        const row = rows.get(args.where.telnyx_call_control_id);
        return row ? { ...row } : null;
      }),
      update: updates,
    },
  };

  const service = new RobocallDetectionService(
    bus as never,
    prisma as never,
    callControl as never,
    alert,
    screening,
  );

  return { service, bus, callControl, alert, screening, updates };
}

/** Speaks a frame count at 20 ms each and pushes it to the gate. */
function feed(h: ReturnType<typeof harness>, frames: Buffer[], callControlId = CALL_A): void {
  for (const frame of frames) {
    h.bus.emit(CALL_FRAME_EVENT, callControlId, frame);
  }
}

/**
 * Lets queued microtasks run.
 *
 * Recording a verdict, hanging up, and writing the `Call` row are separate awaits,
 * so the carrier command lands synchronously while the database write lands a
 * microtask later. Assertions on the recorded row must therefore settle first.
 */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Hands the call over from Spec 005 the way the silence gate does.
 *
 * The promise is returned rather than discarded: `analyzeSpeech` resolves the call
 * row before registering the session, so a test that fed frames without awaiting
 * would push them into a session that does not exist yet.
 */
function handOff(
  h: ReturnType<typeof harness>,
  frames: Buffer[],
  callControlId = CALL_A,
): Promise<void> {
  return h.service.analyzeSpeech({ callControlId, userId: USER_A, audioFrames: frames });
}

describe('RobocallDetectionService (Spec 006 RF-1 through RF-9)', () => {
  let h: ReturnType<typeof harness>;

  beforeEach(() => {
    h = harness();
  });

  afterEach(async () => {
    await h.service.disposeAll();
  });

  describe('handoff entry point (RF-1, RF-8)', () => {
    it('accepts the speech buffer from the silence gate', async () => {
      await handOff(h, Array.from({ length: 5 }, () => humanFrame(1)));

      expect(h.service.activeAnalysisCount).toBe(1);
    });

    it('is a no-op for a call it is not already analysing (RF-8)', async () => {
      await handOff(h, [humanFrame(1)]);
      await handOff(h, [humanFrame(2)]);

      expect(h.service.activeAnalysisCount).toBe(1);
    });

    it('never throws when the buffer is empty (RF-7)', async () => {
      await expect(handOff(h, [])).resolves.toBeUndefined();
    });
  });

  describe('dial tone termination (RF-1, RF-2)', () => {
    it('hangs up a sustained DTMF tone without waiting for the window (RF-2)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 20 }, () => dtmfFrame(0, 0)));

      expect(h.callControl.hangupCall).toHaveBeenCalledWith(CALL_A);
    });

    it('hangs up a carrier tone too (RF-2)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 20 }, () => carrierToneFrame(1100)));

      expect(h.callControl.hangupCall).toHaveBeenCalledWith(CALL_A);
    });

    it('records the tone verdict as ROBOCALL_BLOCKED (RF-4)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 20 }, () => dtmfFrame(0, 0)));

      await settle();

      expect(h.updates).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ final_status: ROBOCALL_BLOCKED_STATUS }),
        }),
      );
    });

    it('sends no user notification for a tone call (RF-5)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 20 }, () => dtmfFrame(0, 0)));

      await settle();

      expect(h.alert.calls).toHaveLength(0);
      await settle();
      expect(h.screening.calls).toHaveLength(0);
    });

    it('does not hang up on a brief tone under 300 ms (RF-2)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 10 }, () => dtmfFrame(0, 0)));

      expect(h.callControl.hangupCall).not.toHaveBeenCalled();
    });
  });

  describe('pre-recorded speech termination (RF-3, RF-4)', () => {
    it('hangs up pre-recorded audio at or above the threshold (RF-3)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 40 }, () => prerecordedFrame()));

      expect(h.callControl.hangupCall).toHaveBeenCalledWith(CALL_A);
    });

    it('stores the confidence score alongside the status (RF-4)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 40 }, () => prerecordedFrame()));

      await settle();

      const update = h.updates.mock.calls.at(-1)?.[0] as {
        data: { final_status: string; robocall_confidence: number };
      };
      expect(update.data.final_status).toBe(ROBOCALL_BLOCKED_STATUS);
      expect(update.data.robocall_confidence).toBeGreaterThanOrEqual(0.8);
      expect(update.data.robocall_confidence).toBeLessThanOrEqual(1);
    });

    it('sends no notification and does not advance to screening (RF-5)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 40 }, () => prerecordedFrame()));

      await settle();

      expect(h.alert.calls).toHaveLength(0);
      await settle();
      expect(h.screening.calls).toHaveLength(0);
    });

    it('hangs up exactly once no matter how much audio follows', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 80 }, () => prerecordedFrame()));

      expect(h.callControl.hangupCall).toHaveBeenCalledTimes(1);
    });
  });

  describe('human fallback (RF-6, RF-7, RF-11)', () => {
    it('exposes the 3.0 second analysis cap', () => {
      expect(MAX_ANALYSIS_SPEECH_MS).toBe(3000);
    });

    it('advances to screening once 3.0s of speech passes below the threshold (RF-6)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 320 }, (_, i) => humanFrame(i)));

      await settle();

      expect(h.screening.calls).toHaveLength(1);
      // RF-6's condition is the window expiring with confidence still below 0.80.
      expect(h.screening.calls[0].reason).toBe('analysis_window_elapsed');
    });

    it('does not hang up a human caller (RF-6)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 320 }, (_, i) => humanFrame(i)));

      expect(h.callControl.hangupCall).not.toHaveBeenCalled();
    });

    it('alerts the user once the caller is known to be human', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 320 }, (_, i) => humanFrame(i)));

      await settle();

      expect(h.alert.calls).toEqual([{ callControlId: CALL_A, userId: USER_A }]);
    });

    it('treats corrupted audio as human rather than hanging up (RF-7)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 40 }, () => corruptedFrame()));

      expect(h.callControl.hangupCall).not.toHaveBeenCalled();
    });

    it('routes unanalysable audio to screening with an explicit reason (RF-7)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 40 }, () => corruptedFrame()));

      expect(h.screening.calls[0].reason).toBe('unanalysable_audio');
    });

    it('does not count silence toward the analysis window', async () => {
      await handOff(h, []);
      feed(h, silenceFrames(200));

      await settle();

      expect(h.screening.calls).toHaveLength(0);
    });

    it('releases the session once it concludes (RF-13)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 320 }, (_, i) => humanFrame(i)));

      expect(h.service.activeAnalysisCount).toBe(0);
      expect(h.service.retainedAudioBytes).toBe(0);
    });
  });

  describe('caller disconnect (RF-9)', () => {
    it('records CALLER_ABANDONED when the caller drops mid-analysis', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 20 }, () => humanFrame(1)));

      h.bus.emit(CALL_STREAM_ENDED_EVENT, CALL_A, 'hangup');
      await Promise.resolve();

      await settle();

      expect(h.updates).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ final_status: 'CALLER_ABANDONED' }),
        }),
      );
    });

    it('issues no redundant hangup after a caller disconnect (RF-9)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 20 }, () => humanFrame(1)));

      h.bus.emit(CALL_STREAM_ENDED_EVENT, CALL_A, 'hangup');
      await Promise.resolve();
      feed(h, Array.from({ length: 200 }, () => humanFrame(2)));
      await Promise.resolve();

      expect(h.callControl.hangupCall).not.toHaveBeenCalled();
    });

    it('drops the analysis and releases buffers (RF-9, RF-13)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 40 }, () => humanFrame(1)));

      h.bus.emit(CALL_STREAM_ENDED_EVENT, CALL_A, 'hangup');
      await Promise.resolve();

      expect(h.service.activeAnalysisCount).toBe(0);
      expect(h.service.retainedAudioBytes).toBe(0);
    });

    it('does not throw when a stream ends that was never analysed (RF-9)', async () => {
      expect(() => h.bus.emit(CALL_STREAM_ENDED_EVENT, 'v3:unknown', 'hangup')).not.toThrow();
    });
  });

  describe('per-call isolation (RF-8)', () => {
    it('analyses two calls independently', async () => {
      const second = 'v3:rob-b';
      h.bus.emit(CALL_STREAM_STARTED_EVENT, second);

      await handOff(h, [], CALL_A);
      await h.service.analyzeSpeech({ callControlId: second, userId: 2, audioFrames: [] });

      feed(h, Array.from({ length: 40 }, () => prerecordedFrame()), CALL_A);

      expect(h.service.activeAnalysisCount).toBe(1);
    });

    it('bounds retained audio while a call is still analysing (RF-13)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 100 }, () => humanFrame(1)));

      // Audio is legitimately retained mid-call; RF-13 forbids retaining it
      // *after* the call. What matters here is that the buffer cannot grow
      // without bound.
      expect(h.service.activeAnalysisCount).toBe(1);
      expect(h.service.retainedAudioBytes).toBeGreaterThan(0);
      expect(h.service.retainedAudioBytes).toBeLessThanOrEqual(
        h.service.maxRetainedAudioBytes,
      );
    });

    it('retains nothing once the call has concluded (RF-13)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 320 }, (_, index) => humanFrame(index)));
      await settle();

      expect(h.service.activeAnalysisCount).toBe(0);
      expect(h.service.retainedAudioBytes).toBe(0);
    });

    it('releases everything on shutdown (RF-13)', async () => {
      await handOff(h, []);
      feed(h, Array.from({ length: 20 }, () => humanFrame(1)));

      await h.service.disposeAll();

      expect(h.service.activeAnalysisCount).toBe(0);
    });
  });
});
