import {
  DEFAULT_VAD_CONFIG,
  VAD_SPEECH,
  VAD_SILENCE,
  VadProcessorService,
  frameDurationMs,
  silenceFrame,
  speechFrame,
  toneFrame,
} from './vad-processor.service';

const SAMPLE_RATE = 16000;

/** 20 ms at 16 kHz, 16-bit mono: 320 samples. */
const FRAME_SAMPLES = 320;

describe('VadProcessorService (Spec 005 RF-2, RF-7, RF-10)', () => {
  let vad: VadProcessorService;

  beforeEach(() => {
    vad = new VadProcessorService(DEFAULT_VAD_CONFIG);
  });

  afterEach(() => {
    vad.reset();
  });

  describe('frame sizing (RF-10)', () => {
    it('reports a 20 ms frame duration for the configured sample rate', () => {
      expect(frameDurationMs(SAMPLE_RATE)).toBe(20);
    });

    it('synthesises a frame of the expected length', () => {
      expect(speechFrame(SAMPLE_RATE).length).toBe(FRAME_SAMPLES * 2);
      expect(silenceFrame(SAMPLE_RATE).length).toBe(FRAME_SAMPLES * 2);
    });
  });

  describe('silence (RF-2, RF-3)', () => {
    it('reports digital silence as non-speech', () => {
      expect(vad.process(silenceFrame(SAMPLE_RATE)).speech).toBe(false);
    });

    it('reports an empty buffer as silence rather than throwing (RF-7)', () => {
      expect(() => vad.process(Buffer.alloc(0))).not.toThrow();
      expect(vad.process(Buffer.alloc(0)).speech).toBe(false);
    });

    it('keeps reporting silence across a long silent run', () => {
      for (let i = 0; i < 40; i += 1) {
        expect(vad.process(silenceFrame(SAMPLE_RATE)).speech).toBe(false);
      }
      expect(vad.process(silenceFrame(SAMPLE_RATE)).speech).toBe(false);
    });
  });

  describe('background noise (edge case)', () => {
    it('does not mistake stationary low-level noise for speech', () => {
      // Let the noise floor adapt to a constant hiss, then keep sending it.
      for (let i = 0; i < 30; i += 1) {
        vad.process(toneFrame(SAMPLE_RATE, 120, 0.012));
      }

      expect(vad.process(toneFrame(SAMPLE_RATE, 120, 0.012)).speech).toBe(false);
    });

    it('reports the adapted noise floor (RF-2)', () => {
      for (let i = 0; i < 30; i += 1) {
        vad.process(toneFrame(SAMPLE_RATE, 120, 0.012));
      }

      const verdict = vad.process(toneFrame(SAMPLE_RATE, 120, 0.012));

      expect(verdict.noiseFloorDbfs).toBeLessThan(-40);
    });
  });

  /**
   * Speech tests prime the detector with silence first. That is not a
   * convenience: the gate exists to catch a far end that stays quiet, so the far
   * end is quiet before it speaks. Priming also gives the noise floor the quiet
   * baseline it anchors to.
   */
  function primeWithSilence(frames = 10): void {
    for (let i = 0; i < frames; i += 1) {
      vad.process(silenceFrame(SAMPLE_RATE));
    }
  }

  describe('human speech (RF-2, RF-6)', () => {
    it('detects sustained speech after the hangover window', () => {
      primeWithSilence();
      let detected = false;
      // Feed more frames than the hangover requires.
      for (let i = 0; i < 10; i += 1) {
        if (vad.process(speechFrame(SAMPLE_RATE)).speech) {
          detected = true;
        }
      }

      expect(detected).toBe(true);
    });

    it('does not confirm speech on the very first loud frame (edge case: isolated click)', () => {
      primeWithSilence();
      // A single transient must not reset the silence timer, so the first frame
      // of a burst is still provisional.
      expect(vad.process(speechFrame(SAMPLE_RATE)).speech).toBe(false);
    });

    it('ignores an isolated click between silent frames (edge case: brief cough)', () => {
      primeWithSilence();
      vad.process(speechFrame(SAMPLE_RATE));

      expect(vad.process(silenceFrame(SAMPLE_RATE)).speech).toBe(false);
    });

    it('keeps reporting speech while the voice continues', () => {
      primeWithSilence();
      let last = vad.process(speechFrame(SAMPLE_RATE));
      for (let i = 0; i < 20; i += 1) {
        last = vad.process(speechFrame(SAMPLE_RATE));
      }

      // The floor must not creep up to the voice level and silence it again.
      expect(last.speech).toBe(true);
    });

    it('reports a probability alongside the decision', () => {
      primeWithSilence();
      let verdict = vad.process(speechFrame(SAMPLE_RATE));
      for (let i = 0; i < 10; i += 1) {
        verdict = vad.process(speechFrame(SAMPLE_RATE));
      }

      expect(verdict.probability).toBeGreaterThan(0.5);
      expect(verdict.speech).toBe(true);
    });
  });

  describe('resource hygiene (RF-12)', () => {
    it('retains no audio frames between calls', () => {
      for (let i = 0; i < 100; i += 1) {
        vad.process(speechFrame(SAMPLE_RATE));
      }

      expect(vad.retainedFrameBytes).toBe(0);
    });

    it('reset clears the adapted noise floor and hangover state', () => {
      for (let i = 0; i < 30; i += 1) {
        vad.process(toneFrame(SAMPLE_RATE, 120, 0.012));
      }

      vad.reset();

      // A fresh processor reports the default floor, not the adapted one.
      const verdict = vad.process(Buffer.alloc(0));
      expect(verdict.noiseFloorDbfs).toBe(DEFAULT_VAD_CONFIG.absoluteFloorDbfs);
    });
  });

  describe('determinism', () => {
    it('produces identical verdicts for identical input (RF-10)', () => {
      const first = new VadProcessorService(DEFAULT_VAD_CONFIG);
      const second = new VadProcessorService(DEFAULT_VAD_CONFIG);
      const frames = [speechFrame(SAMPLE_RATE), silenceFrame(SAMPLE_RATE), speechFrame(SAMPLE_RATE)];

      const a = frames.map((frame) => first.process(frame));
      const b = frames.map((frame) => second.process(frame));

      expect(a.map((v) => v.speech)).toEqual(b.map((v) => v.speech));
    });

    it('exposes the two named verdicts used by the gate', () => {
      expect([VAD_SILENCE, VAD_SPEECH]).toEqual([false, true]);
    });
  });
});
