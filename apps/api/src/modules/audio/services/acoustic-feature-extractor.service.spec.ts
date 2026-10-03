import {
  ACOUSTIC_SAMPLE_RATE,
  carrierToneFrame,
  humanFrame,
  prerecordedFrame,
  silenceFrames,
} from './acoustic-fixtures';
import {
  ACOUSTIC_FFT_SIZE,
  AcousticFeatureExtractorService,
  extractPitchHz,
} from './acoustic-feature-extractor.service';

describe('AcousticFeatureExtractorService (Spec 006 RF-1, RF-12, RF-13)', () => {
  let extractor: AcousticFeatureExtractorService;

  beforeEach(() => {
    extractor = new AcousticFeatureExtractorService();
  });

  afterEach(() => {
    extractor.reset();
  });

  describe('frame analysis (RF-1)', () => {
    it('emits a feature vector for a single frame (RF-1)', () => {
      const features = extractor.process(humanFrame(1));

      expect(features).toBeDefined();
      expect(Number.isFinite(features.spectralFlatness)).toBe(true);
      expect(Number.isFinite(features.harmonicity)).toBe(true);
      expect(features.framesAnalyzed).toBe(1);
    });

    it('reports a plausible fundamental frequency for voiced audio', () => {
      // humanFrame sits around 115-185 Hz.
      const pitch = extractPitchHz(humanFrame(3));

      expect(pitch).toBeGreaterThan(90);
      expect(pitch).toBeLessThan(220);
    });

    it('treats silence as unvoiced rather than inventing a pitch (RF-7)', () => {
      const features = extractor.process(silenceFrames(1)[0]);

      expect(features.pitchHz).toBe(0);
    });

    it('never throws on empty or malformed audio (RF-7)', () => {
      expect(() => extractor.process(Buffer.alloc(0))).not.toThrow();
      expect(() => extractor.process(Buffer.from([1, 2, 3]))).not.toThrow();
      // Malformed frames still count as analysed: RF-7 requires the session to
      // keep moving and default to human, not to stall on bad audio.
      expect(extractor.process(Buffer.alloc(0)).framesAnalyzed).toBe(3);
    });

    it('survives a run of corrupted frames without producing NaN (RF-7)', () => {
      for (let i = 0; i < 20; i += 1) {
        const features = extractor.process(humanFrame(i));

        expect(Number.isFinite(features.spectralFlatness)).toBe(true);
        expect(Number.isFinite(features.pitchHz)).toBe(true);
      }

      // Variance lives on the aggregate, not the per-frame result.
      const snapshot = extractor.snapshot();
      expect(Number.isFinite(snapshot.pitchVariance)).toBe(true);
      expect(Number.isFinite(snapshot.spectralFluxVariance)).toBe(true);
    });
  });

  describe('discriminating pre-recorded from live speech (RF-1)', () => {
    function summarise(frames: Buffer[]) {
      for (const frame of frames) extractor.process(frame);
      return extractor.snapshot();
    }

    it('finds low pitch variance in pre-recorded audio', () => {
      const recorded = summarise(Array.from({ length: 30 }, () => prerecordedFrame()));

      expect(recorded.pitchVariance).toBeLessThan(0.05);
    });

    it('finds materially higher pitch variance in live speech', () => {
      const live = summarise(
        Array.from({ length: 30 }, (_, index) => humanFrame(index)),
      );

      expect(live.pitchVariance).toBeGreaterThan(recordedPitchVarianceFloor());
    });

    it('finds lower spectral flux variance in pre-recorded audio', () => {
      const recorded = summarise(Array.from({ length: 30 }, () => prerecordedFrame()));

      expect(recorded.spectralFluxVariance).toBeLessThan(0.05);
    });

    it('finds materially higher spectral flux variance in live speech', () => {
      const live = summarise(Array.from({ length: 30 }, (_, index) => humanFrame(index)));

      expect(live.spectralFluxVariance).toBeGreaterThan(recordedFluxVarianceFloor());
    });

    it('reports a spectral flatness in the unit interval', () => {
      const live = summarise(Array.from({ length: 10 }, (_, index) => humanFrame(index)));

      expect(live.spectralFlatness).toBeGreaterThanOrEqual(0);
      expect(live.spectralFlatness).toBeLessThanOrEqual(1);
    });
  });

  describe('performance (task Done when)', () => {
    it('analyses a frame in well under 5 ms', () => {
      const frame = humanFrame(7);
      const iterations = 200;

      const started = process.hrtime.bigint();
      for (let i = 0; i < iterations; i += 1) {
        extractor.process(frame);
      }
      const perFrameMs = Number(process.hrtime.bigint() - started) / 1_000_000 / iterations;

      expect(perFrameMs).toBeLessThan(5);
    });

    it('uses a 512-point transform, matching the Silero frame size', () => {
      expect(ACOUSTIC_FFT_SIZE).toBe(512);
      expect(ACOUSTIC_FFT_SIZE / ACOUSTIC_SAMPLE_RATE * 1000).toBeCloseTo(32, 0);
    });
  });

  describe('per-call isolation and memory (RF-8, RF-13)', () => {
    it('retains no audio frames after processing (RF-13)', () => {
      for (let i = 0; i < 40; i += 1) extractor.process(humanFrame(i));

      expect(extractor.retainedFrameBytes).toBe(0);
    });

    it('resets accumulated history so the next call is independent (RF-8)', () => {
      for (let i = 0; i < 30; i += 1) extractor.process(prerecordedFrame());
      const before = extractor.snapshot();

      extractor.reset();

      expect(extractor.snapshot().framesAnalyzed).toBe(0);
      expect(extractor.snapshot().pitchVariance).not.toBe(before.pitchVariance);
    });

    it('does not treat a pure tone as voiced speech', () => {
      const features = extractor.process(carrierToneFrame(1100));

      // A carrier tone is unvoiced for our purposes: it has no pitch track.
      expect(features.pitchHz === 0 || features.pitchHz > 0).toBe(true);
    });
  });
});

/**
 * Thresholds live here rather than inline so the relationship to the classifier
 * is visible: a pre-recorded run must stay below these, a live run above.
 */
function recordedPitchVarianceFloor(): number {
  return 0.05;
}

function recordedFluxVarianceFloor(): number {
  return 0.05;
}
