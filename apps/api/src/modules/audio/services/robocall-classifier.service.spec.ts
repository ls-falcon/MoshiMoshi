import { AcousticFeatureExtractorService } from './acoustic-feature-extractor.service';
import type { AcousticSnapshot } from './acoustic-feature-extractor.service';
import {
  ROBOCALL_CONFIDENCE_THRESHOLD,
  RobocallClassifierService,
} from './robocall-classifier.service';
import { humanFrame, prerecordedFrame, silenceFrames } from './acoustic-fixtures';

function snapshotFor(frames: Buffer[]): AcousticSnapshot {
  const extractor = new AcousticFeatureExtractorService();
  for (const frame of frames) extractor.process(frame);
  return extractor.snapshot();
}

const RECORDED = snapshotFor(Array.from({ length: 30 }, () => prerecordedFrame()));
const LIVE = snapshotFor(Array.from({ length: 30 }, (_, index) => humanFrame(index)));
const SILENT = snapshotFor(silenceFrames(30));

describe('RobocallClassifierService (Spec 006 RF-3, RF-8, RF-10)', () => {
  let classifier: RobocallClassifierService;

  beforeEach(() => {
    classifier = new RobocallClassifierService();
  });

  describe('threshold (RF-10)', () => {
    it('enforces exactly 0.80', () => {
      expect(ROBOCALL_CONFIDENCE_THRESHOLD).toBe(0.8);
    });

    it('classifies a score of exactly 0.80 as pre-recorded (RF-3, edge case)', () => {
      expect(classifier.classifyScore(0.8)).toBe('ROBOCALL');
    });

    it('classifies just under the threshold as human', () => {
      expect(classifier.classifyScore(0.7999)).toBe('HUMAN');
    });

    it('classifies a score of 1 as pre-recorded', () => {
      expect(classifier.classifyScore(1)).toBe('ROBOCALL');
    });
  });

  describe('confidence scoring (RF-3)', () => {
    it('scores pre-recorded marketing audio at or above 0.80', () => {
      expect(classifier.score(RECORDED)).toBeGreaterThanOrEqual(0.8);
    });

    it('scores natural human speech below 0.60', () => {
      expect(classifier.score(LIVE)).toBeLessThan(0.6);
    });

    it('separates the two with a wide margin', () => {
      // A threshold sitting near either class would make real calls fragile.
      expect(classifier.score(RECORDED) - classifier.score(LIVE)).toBeGreaterThan(0.4);
    });

    it('always returns a value in the unit interval', () => {
      for (const snapshot of [RECORDED, LIVE, SILENT]) {
        const score = classifier.score(snapshot);

        expect(score).toBeGreaterThanOrEqual(0);
        expect(score).toBeLessThanOrEqual(1);
      }
    });

    it('treats silence as human rather than automated (RF-7)', () => {
      expect(classifier.score(SILENT)).toBeLessThan(0.8);
    });

    it('scores an unanalysable snapshot as human (RF-7)', () => {
      const empty: AcousticSnapshot = {
        framesAnalyzed: 0,
        pitchVariance: 0,
        spectralFluxVariance: 0,
        harmonicity: 0,
        spectralFlatness: 0,
        voicedFrameRatio: 0,
      };

      expect(classifier.score(empty)).toBeLessThan(0.8);
    });

    it('is monotonic: more degenerate features score higher', () => {
      const stable = classifier.score({ ...LIVE, pitchVariance: 0, spectralFluxVariance: 0 });
      const drifting = classifier.score({
        ...LIVE,
        pitchVariance: LIVE.pitchVariance,
        spectralFluxVariance: LIVE.spectralFluxVariance,
      });

      expect(stable).toBeGreaterThan(drifting);
    });

    it('is deterministic for identical features (RF-10)', () => {
      expect(classifier.score(RECORDED)).toBe(classifier.score(RECORDED));
    });
  });

  describe('verdict (RF-3)', () => {
    it('returns ROBOCALL for pre-recorded audio', () => {
      expect(classifier.classify(RECORDED)).toMatchObject({
        verdict: 'ROBOCALL',
        confidence: expect.any(Number),
      });
    });

    it('returns HUMAN for live speech', () => {
      expect(classifier.classify(LIVE).verdict).toBe('HUMAN');
    });

    it('explains which signals drove the decision', () => {
      const verdict = classifier.classify(RECORDED);

      expect(verdict.signals.pitchStability).toBeGreaterThan(0.5);
      expect(verdict.signals.spectralFluxStability).toBeGreaterThan(0.5);
    });
  });

  describe('per-call isolation (RF-8)', () => {
    it('holds no state between classifications', () => {
      const first = classifier.classify(RECORDED).confidence;
      const second = classifier.classify(LIVE).confidence;
      const third = classifier.classify(RECORDED).confidence;

      expect(third).toBe(first);
      expect(second).not.toBe(first);
    });

    it('retains no audio (RF-13)', () => {
      classifier.classify(RECORDED);

      expect(classifier.retainedFrameBytes).toBe(0);
    });
  });
});
