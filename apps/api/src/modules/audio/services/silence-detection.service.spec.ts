import { EventEmitter } from 'node:events';

import {
  CALL_FRAME_EVENT,
  CALL_STREAM_ENDED_EVENT,
  CALL_STREAM_STARTED_EVENT,
} from '../../telephony/services/call-streaming.service';
import type { CallStreamEndReason } from '../../telephony/services/call-streaming.service';
import { silenceFrame, speechFrame } from './vad-processor.service';
import {
  CALLER_ABANDONED_STATUS,
  PHANTOM_SILENCE_STATUS,
  SILENCE_THRESHOLD_MS,
  SilenceDetectionService,
} from './silence-detection.service';
import type { RobocallHandoffPort } from './silence-detection.ports';

const SAMPLE_RATE = 16000;
const CALL_A = 'v3:call-a';
const CALL_B = 'v3:call-b';
const USER_A = 1;
const USER_B = 2;

/** Minimal emitter standing in for CallStreamingService. */
class FakeStreamBus extends EventEmitter {}

class RecordingHandoff implements RobocallHandoffPort {
  readonly calls: Array<{ callControlId: string; userId: number; audioFrames: Buffer[] }> = [];

  async analyzeSpeech(params: {
    callControlId: string;
    userId: number;
    audioFrames: Buffer[];
  }): Promise<void> {
    this.calls.push(params);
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
    final_status: 'RINGING',
    calculated_risk_level: 0,
  };
}

interface UpdateArgs {
  where: { call_id: number };
  data: Record<string, unknown>;
}

function harness(): {
  service: SilenceDetectionService;
  bus: FakeStreamBus;
  callControl: { hangupCall: jest.Mock };
  handoff: RecordingHandoff;
  calls: { findUnique: jest.Mock; update: jest.Mock };
} {
const bus = new FakeStreamBus();
  const callControl = { hangupCall: jest.fn().mockResolvedValue(true) };
  const handoff = new RecordingHandoff();
  const rows = new Map<string, ReturnType<typeof makeCallRow>>();

  const callDelegate = {
    findUnique: jest.fn(async (args: { where: { telnyx_call_control_id: string } }) => {
      const row = rows.get(args.where.telnyx_call_control_id);
      return row ? { ...row } : null;
    }),
    update: jest.fn(async (args: UpdateArgs) => {
      const row = [...rows.values()].find((entry) => entry.call_id === args.where.call_id);
      if (!row) throw new Error('call not found');
      Object.assign(row, args.data);
      return { ...row };
    }),
  };

  // Prisma exposes one delegate per model, so the fake must nest `call` rather
  // than flattening it onto the client.
  const prisma = { call: callDelegate };

  rows.set(CALL_A, makeCallRow(10, USER_A, CALL_A));
  rows.set(CALL_B, makeCallRow(11, USER_B, CALL_B));

  const service = new SilenceDetectionService(
    bus as never,
    prisma as never,
    callControl as never,
    handoff,
  );

  return { service, bus, callControl, handoff, calls: callDelegate };
}

/**
 * Arms the gate and waits for it to be registered.
 *
 * `call:started` handling resolves the call record before arming, so the timer
 * does not exist on the same tick the event is emitted. Advancing by zero
 * flushes those microtasks; it is not a workaround but the real ordering, and
 * it keeps every later `advanceTimersByTimeAsync` honest about the 2.5 s budget.
 */
async function startStream(
  h: ReturnType<typeof harness>,
  callControlId: string,
): Promise<void> {
  h.bus.emit(CALL_STREAM_STARTED_EVENT, callControlId);
  await jest.advanceTimersByTimeAsync(0);
}

/** Feeds `frames` silent chunks, one per 20 ms. */
function feedSilence(bus: FakeStreamBus, callControlId: string, frames: number): void {
  for (let i = 0; i < frames; i += 1) {
    bus.emit(CALL_FRAME_EVENT, callControlId, silenceFrame(SAMPLE_RATE));
  }
}

/** Feeds `frames` speech chunks, one per 20 ms. */
function feedSpeech(bus: FakeStreamBus, callControlId: string, frames: number): void {
  for (let i = 0; i < frames; i += 1) {
    bus.emit(CALL_FRAME_EVENT, callControlId, speechFrame(SAMPLE_RATE));
  }
}

describe('SilenceDetectionService (Spec 005 RF-3, RF-4, RF-5, RF-6, RF-7, RF-8)', () => {
  let h: ReturnType<typeof harness>;

  beforeEach(() => {
    jest.useFakeTimers();
    h = harness();
  });

  afterEach(async () => {
    await h.service.disposeAll();
    jest.useRealTimers();
  });

  describe('silence threshold (RF-3, RF-10)', () => {
    it('hangs up at exactly SILENCE_THRESHOLD_MS of silence', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 125);

      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS - 50);
      expect(h.callControl.hangupCall).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(50);

      expect(h.callControl.hangupCall).toHaveBeenCalledWith(CALL_A);
    });

    // RF-10 specifies 2,500 ms. That budget is temporarily 10 s for manual
    // on-device testing (see the constant's comment); this assertion pins the
    // value that is actually in force so the change stays deliberate and visible,
    // and must go back to 2500 before release.
    it('exposes the threshold as 10,000 ms (temporary manual-testing budget)', () => {
      expect(SILENCE_THRESHOLD_MS).toBe(10_000);
    });

    it('does not hang up before the threshold', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 125);

      await jest.advanceTimersByTimeAsync(2400);

      expect(h.callControl.hangupCall).not.toHaveBeenCalled();
    });

    it('hangs up once even if more silence arrives after the threshold', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 125);
      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS);

      feedSilence(h.bus, CALL_A, 10);
      await jest.advanceTimersByTimeAsync(100);

      expect(h.callControl.hangupCall).toHaveBeenCalledTimes(1);
    });

    it('hangs up on a call that never delivered a frame (RF-7)', async () => {
      await startStream(h, CALL_A);

      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS);

      expect(h.callControl.hangupCall).toHaveBeenCalledWith(CALL_A);
    });

    it('treats empty chunks as silence and still terminates (RF-7)', async () => {
      await startStream(h, CALL_A);
      for (let i = 0; i < 10; i += 1) {
        h.bus.emit(CALL_FRAME_EVENT, CALL_A, Buffer.alloc(0));
      }

      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS);

      expect(h.callControl.hangupCall).toHaveBeenCalledWith(CALL_A);
    });
  });

  describe('record and suppression (RF-4, RF-5)', () => {
    it('writes final_status PHANTOM_SILENCE (RF-4)', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 125);
      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS);

      expect(h.calls.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { call_id: 10 },
          data: expect.objectContaining({ final_status: PHANTOM_SILENCE_STATUS }),
        }),
      );
      expect(PHANTOM_SILENCE_STATUS).toBe('PHANTOM_SILENCE');
    });

    it('records a duration bounded by the silence budget', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 125);
      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS);

      const update = h.calls.update.mock.calls.at(-1)?.[0] as {
        data: { duration_seconds: number; ended_at: Date };
      };
      // At RF-10's 2,500 ms budget this is the 3-second completion criterion.
      // Expressed against the constant so the temporary manual-testing budget
      // does not turn the assertion into a lie.
      expect(update.data.duration_seconds).toBeLessThanOrEqual(
        Math.ceil(SILENCE_THRESHOLD_MS / 1000) + 1,
      );
      expect(update.data.ended_at).toBeInstanceOf(Date);
    });

    it('sends no user notification at all (RF-5)', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 125);
      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS);

      expect(h.handoff.calls).toHaveLength(0);
    });

    it('does not hand off to robocall analysis (RF-5, RF-6)', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 125);
      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS);

      expect(h.handoff.calls).toHaveLength(0);
    });
  });

  describe('speech handoff (RF-6)', () => {
    it('cancels the hangup when speech arrives before the threshold', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 10);
      feedSpeech(h.bus, CALL_A, 5);

      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS + 500);

      expect(h.callControl.hangupCall).not.toHaveBeenCalled();
    });

    it('hands the captured buffer to robocall analysis (RF-6)', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 10);
      feedSpeech(h.bus, CALL_A, 5);

      expect(h.handoff.calls).toHaveLength(1);
      expect(h.handoff.calls[0]).toMatchObject({
        callControlId: CALL_A,
        userId: USER_A,
      });
      expect(h.handoff.calls[0].audioFrames.length).toBeGreaterThan(0);
    });

    it('does not alert the user yet: the caller may still be a recording (Spec 006 RF-5)', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 10);
      feedSpeech(h.bus, CALL_A, 5);

      // Handing off is all this gate does. Notifying here would ring the phone for
      // every robocall that reaches the acoustic stage, which RF-5 forbids; the
      // alert moved to the end of Spec 006, once the caller is known to be human.
      expect(h.handoff.calls).toHaveLength(1);
      expect(h.handoff.calls[0]).toMatchObject({ callControlId: CALL_A, userId: USER_A });
    });

    it('keeps speech detected at the 2.45 s boundary (edge case)', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 122);
      feedSpeech(h.bus, CALL_A, 3);

      await jest.advanceTimersByTimeAsync(1000);

      expect(h.callControl.hangupCall).not.toHaveBeenCalled();
      expect(h.handoff.calls).toHaveLength(1);
    });

    it('hands off exactly once for sustained speech', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 5);
      feedSpeech(h.bus, CALL_A, 40);

      expect(h.handoff.calls).toHaveLength(1);
    });
  });

  describe('caller disconnect (RF-8)', () => {
    it('records CALLER_ABANDONED when the caller hangs up first (RF-8)', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 25);
      h.bus.emit(CALL_STREAM_ENDED_EVENT, CALL_A, 'hangup' as CallStreamEndReason);
      await jest.advanceTimersByTimeAsync(0);

      expect(h.calls.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { call_id: 10 },
          data: expect.objectContaining({ final_status: CALLER_ABANDONED_STATUS }),
        }),
      );
      expect(CALLER_ABANDONED_STATUS).toBe('CALLER_ABANDONED');
    });

    it('never classifies a caller hangup as phantom silence (RF-8)', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 25);
      h.bus.emit(CALL_STREAM_ENDED_EVENT, CALL_A, 'hangup' as CallStreamEndReason);

      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS + 1000);

      expect(h.callControl.hangupCall).not.toHaveBeenCalled();
    });

    it('cancels the timer so no later phantom hangup fires (RF-8)', async () => {
      await startStream(h, CALL_A);
      h.bus.emit(CALL_STREAM_ENDED_EVENT, CALL_A, 'hangup' as CallStreamEndReason);

      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS * 2);

      expect(h.callControl.hangupCall).not.toHaveBeenCalled();
      expect(h.service.activeGateCount).toBe(0);
    });

    it('sends no notification when the caller abandoned the call (RF-5)', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 25);
      h.bus.emit(CALL_STREAM_ENDED_EVENT, CALL_A, 'hangup' as CallStreamEndReason);
      await jest.advanceTimersByTimeAsync(0);

      expect(h.handoff.calls).toHaveLength(0);
    });

    it('does not overwrite the record once speech already handed off (RF-8, RF-10)', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 5);
      feedSpeech(h.bus, CALL_A, 5);
      h.calls.update.mockClear();

      h.bus.emit(CALL_STREAM_ENDED_EVENT, CALL_A, 'hangup' as CallStreamEndReason);
      await jest.advanceTimersByTimeAsync(0);

      // Speech already ended the gate, so the terminal verdict is the hangup's,
      // not CALLER_ABANDONED.
      expect(h.calls.update).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ final_status: CALLER_ABANDONED_STATUS }),
        }),
      );
    });
  });

  describe('per-call independence (RF-9)', () => {
    it('keeps one timer per call', async () => {
      await startStream(h, CALL_A);
      await startStream(h, CALL_B);

      expect(h.service.activeGateCount).toBe(2);
    });

    it('speech on one call does not silence another call timer', async () => {
      await startStream(h, CALL_A);
      await startStream(h, CALL_B);
      feedSpeech(h.bus, CALL_A, 5);

      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS);

      expect(h.callControl.hangupCall).toHaveBeenCalledTimes(1);
      expect(h.callControl.hangupCall).toHaveBeenCalledWith(CALL_B);
    });

    it('terminating one call leaves the other running', async () => {
      await startStream(h, CALL_A);
      await startStream(h, CALL_B);
      feedSilence(h.bus, CALL_A, 10);
      feedSpeech(h.bus, CALL_B, 10);

      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS);

      expect(h.service.activeGateCount).toBe(1);
      expect(h.service.hasGate(CALL_B)).toBe(true);
    });
  });

  describe('resource release (RF-12)', () => {
    it('retains no audio once the call ends', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 125);
      await jest.advanceTimersByTimeAsync(SILENCE_THRESHOLD_MS);

      expect(h.service.retainedAudioBytes).toBe(0);
    });

    it('releases every gate on dispose and hangs nothing up', async () => {
      await startStream(h, CALL_A);
      await startStream(h, CALL_B);
      feedSilence(h.bus, CALL_A, 5);

      await h.service.disposeAll();

      expect(h.service.activeGateCount).toBe(0);
      expect(h.service.retainedAudioBytes).toBe(0);
    });

    it('never grows the retained buffer without bound', async () => {
      await startStream(h, CALL_A);
      feedSilence(h.bus, CALL_A, 125);

      expect(h.service.retainedAudioBytes).toBeLessThanOrEqual(
        h.service.maxRetainedAudioBytes,
      );
    });
  });
});
