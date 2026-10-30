import {
  DEEPFAKE_HANGUP_CONSISTENCY,
  DEEPFAKE_HANGUP_SCORE,
  DEEPFAKE_LABELS,
  deepfakeLabel,
  isConfidentDeepfake,
  readDeepfakeVerdict,
} from './deepfake';

describe('deepfake verdict contract (Spec 006)', () => {
  it('cuts only on a fake verdict that clears both thresholds (RF-3)', () => {
    expect(DEEPFAKE_HANGUP_SCORE).toBe(0.8);
    expect(DEEPFAKE_HANGUP_CONSISTENCY).toBe(90);

    expect(isConfidentDeepfake({ result: 'fake', score: 0.9, consistency: 95 })).toBe(true);
    expect(isConfidentDeepfake({ result: 'fake', score: 0.79, consistency: 99 })).toBe(false);
    expect(isConfidentDeepfake({ result: 'fake', score: 0.99, consistency: 60 })).toBe(false);
    expect(isConfidentDeepfake({ result: 'real', score: 0.1, consistency: 99 })).toBe(false);
    expect(isConfidentDeepfake(null)).toBe(false);
  });

  it('spells out the uncertainty when a fake verdict is weak (RF-4)', () => {
    expect(deepfakeLabel({ result: 'fake', score: 0.95, consistency: 97 })).toBe(
      DEEPFAKE_LABELS.fake,
    );
    expect(deepfakeLabel({ result: 'fake', score: 0.95, consistency: 50 })).toContain(
      'baja confianza',
    );
    expect(deepfakeLabel({ result: 'real', score: 0.1, consistency: 99 })).toBe('Voz humana');
    expect(deepfakeLabel({ result: 'silence_timeout', score: null, consistency: null })).toBe(
      'Sin voz analizable',
    );
  });

  it('reads a verdict from wire data and rejects the unusable ones', () => {
    expect(readDeepfakeVerdict({ result: 'fake', score: 0.9, consistency: 92 })).toEqual({
      result: 'fake',
      score: 0.9,
      consistency: 92,
    });
    expect(readDeepfakeVerdict({ result: 'silence_timeout' })).toEqual({
      result: 'silence_timeout',
      score: null,
      consistency: null,
    });
    expect(readDeepfakeVerdict({ result: 'maybe' })).toBeNull();
    expect(readDeepfakeVerdict(null)).toBeNull();
  });
});
