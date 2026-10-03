import {
  CARRIER_TONE_DETECTION_MS,
  ToneDetectorService,
  toneDurationMs,
} from './tone-detector.service';
import {
  ACOUSTIC_SAMPLE_RATE,
  CARRIER_TONE_FREQUENCIES,
  DTMF_HIGH_FREQUENCIES,
  DTMF_LOW_FREQUENCIES,
  carrierToneFrame,
  dtmfFrame,
  humanFrame,
  prerecordedFrame,
  silenceFrames,
} from './acoustic-fixtures';

describe('ToneDetectorService (Spec 006 RF-1, RF-2)', () => {
  let detector: ToneDetectorService;

  beforeEach(() => {
    detector = new ToneDetectorService();
  });

  afterEach(() => {
    detector.reset();
  });

  describe('single-frame classification', () => {
    it('detects every DTMF digit pair (RF-1)', () => {
      for (let row = 0; row < DTMF_LOW_FREQUENCIES.length; row += 1) {
        for (let column = 0; column < DTMF_HIGH_FREQUENCIES.length; column += 1) {
          const verdict = detector.classify(dtmfFrame(row, column));

          expect(verdict.isTone).toBe(true);
          expect(verdict.kind).toBe('DTMF');
          expect(verdict.frequenciesHz).toEqual(
            expect.arrayContaining([DTMF_LOW_FREQUENCIES[row], DTMF_HIGH_FREQUENCIES[column]]),
          );
        }
      }
    });

    it('detects a fax/carrier tone (RF-1, RF-2)', () => {
      for (const frequency of CARRIER_TONE_FREQUENCIES) {
        const verdict = detector.classify(carrierToneFrame(frequency));

        expect(verdict.isTone).toBe(true);
        expect(verdict.kind).toBe('CARRIER');
        expect(verdict.frequenciesHz[0]).toBeCloseTo(frequency, -1);
      }
    });

    it('does not classify speech as a tone (RF-1)', () => {
      expect(detector.classify(humanFrame(1)).isTone).toBe(false);
      expect(detector.classify(prerecordedFrame()).isTone).toBe(false);
    });

    it('does not classify silence as a tone (RF-1)', () => {
      expect(detector.classify(silenceFrames(1)[0]).isTone).toBe(false);
    });

    it('tolerates an empty or malformed frame without throwing (RF-7)', () => {
      expect(() => detector.classify(Buffer.alloc(0))).not.toThrow();
      expect(detector.classify(Buffer.alloc(0)).isTone).toBe(false);
      expect(detector.classify(Buffer.from([1, 2, 3])).isTone).toBe(false);
    });

    it('does not fire on a brief transient tone, only a sustained one (RF-2)', () => {
      // One frame is 20 ms, far below the 300 ms sustain requirement.
      detector.push(dtmfFrame(0, 0));

      expect(detector.toneDurationMs).toBeLessThan(CARRIER_TONE_DETECTION_MS);
      expect(detector.sustainedToneDetected).toBe(false);
    });
  });

  describe('sustained tone detection (RF-2)', () => {
    it('exposes the 300 ms sustain threshold', () => {
      expect(CARRIER_TONE_DETECTION_MS).toBe(300);
    });

    it('fires once a DTMF tone has been continuous for 300 ms', () => {
      // 20 ms per frame, so 16 frames is 320 ms.
      for (let i = 0; i < 16; i += 1) {
        detector.push(dtmfFrame(1, 2));
      }

      expect(detector.toneDurationMs).toBeGreaterThanOrEqual(CARRIER_TONE_DETECTION_MS);
      expect(detector.sustainedToneDetected).toBe(true);
    });

    it('fires within 400 ms of the tone starting (task Done when)', () => {
      const startedAt = Date.now();
      let fired = false;
      for (let i = 0; i < 20 && !fired; i += 1) {
        detector.push(dtmfFrame(0, 0));
        fired = detector.sustainedToneDetected;
      }

      expect(fired).toBe(true);
      // Wall-clock here is real elapsed time; the acoustic budget is 320 ms.
      expect(Date.now() - startedAt).toBeLessThan(400);
    });

    it('does not fire before the threshold is met (RF-2)', () => {
      for (let i = 0; i < 10; i += 1) {
        detector.push(dtmfFrame(0, 0));
      }

      expect(detector.sustainedToneDetected).toBe(false);
    });

    it('breaks the run when the tone stops, so two blips do not accumulate (RF-2)', () => {
      for (let i = 0; i < 10; i += 1) detector.push(dtmfFrame(0, 0));
      detector.push(silenceFrames(1)[0]);

      expect(toneDurationMs(detector)).toBe(0);
      expect(detector.sustainedToneDetected).toBe(false);
    });

    it('does not accumulate across interleaved speech (RF-2)', () => {
      for (let round = 0; round < 4; round += 1) {
        for (let i = 0; i < 8; i += 1) detector.push(dtmfFrame(0, 0));
        for (let i = 0; i < 8; i += 1) detector.push(humanFrame(round));
      }

      expect(detector.sustainedToneDetected).toBe(false);
    });

    it('keeps the same threshold for carrier tones as for DTMF (RF-2)', () => {
      for (let i = 0; i < 16; i += 1) detector.push(carrierToneFrame(1100));

      expect(detector.sustainedToneDetected).toBe(true);
    });
  });

  describe('per-call isolation (RF-8)', () => {
    it('exposes the sample rate it assumes', () => {
      expect(detector.sampleRate).toBe(ACOUSTIC_SAMPLE_RATE);
    });

    it('resets accumulated tone time so the next call starts clean (RF-8)', () => {
      for (let i = 0; i < 16; i += 1) detector.push(dtmfFrame(0, 0));
      expect(detector.sustainedToneDetected).toBe(true);

      detector.reset();

      expect(detector.toneDurationMs).toBe(0);
      expect(detector.sustainedToneDetected).toBe(false);
    });

    it('retains no audio between calls (RF-13)', () => {
      for (let i = 0; i < 16; i += 1) detector.push(dtmfFrame(0, 0));

      expect(detector.retainedFrameBytes).toBe(0);
    });
  });
});
