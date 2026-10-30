/**
 * Spec 006: the carrier's synthetic-voice verdict.
 *
 * Telnyx runs the classification on the remote party's audio while the call is in
 * progress and reports exactly one result per answered call: `real`, `fake`, or
 * `silence_timeout` when there was no analysable speech at all. `score` and
 * `consistency` are null for a timeout, and `consistency` is the model's agreement
 * across frames — a high score on an inconsistent verdict is not evidence.
 */

export type DeepfakeResult = 'real' | 'fake' | 'silence_timeout';

export interface DeepfakeVerdict {
  result: DeepfakeResult;
  /** Probability the audio is synthetic, 0–1. Null for `silence_timeout`. */
  score: number | null;
  /** Cross-frame agreement, 0–100. Null for `silence_timeout`. */
  consistency: number | null;
}

/** The score a `fake` verdict needs before the call is cut (Spec 006 RF-3). */
export const DEEPFAKE_HANGUP_SCORE = 0.8;

/** The cross-frame agreement a `fake` verdict needs before the call is cut. */
export const DEEPFAKE_HANGUP_CONSISTENCY = 90;

/**
 * True only when the verdict is strong enough to end the call on its own.
 *
 * Below either threshold the verdict is shown to the user instead: hanging up on a
 * real person is worse than letting them decide.
 */
export function isConfidentDeepfake(verdict: DeepfakeVerdict | null): boolean {
  if (verdict === null || verdict.result !== 'fake') {
    return false;
  }
  return (
    verdict.score !== null &&
    verdict.score >= DEEPFAKE_HANGUP_SCORE &&
    verdict.consistency !== null &&
    verdict.consistency >= DEEPFAKE_HANGUP_CONSISTENCY
  );
}

/** Spanish labels for the verdict, shown on the offer and in the history (RF-14). */
export const DEEPFAKE_LABELS: Readonly<Record<DeepfakeResult, string>> = Object.freeze({
  real: 'Voz humana',
  fake: 'Voz sintética detectada',
  silence_timeout: 'Sin voz analizable',
});

/** The label for a verdict, with the uncertainty spelled out when it is weak. */
export function deepfakeLabel(verdict: DeepfakeVerdict): string {
  if (verdict.result !== 'fake') {
    return DEEPFAKE_LABELS[verdict.result];
  }
  return isConfidentDeepfake(verdict)
    ? DEEPFAKE_LABELS.fake
    : `${DEEPFAKE_LABELS.fake} (baja confianza)`;
}

/** Reads a verdict out of wire data, tolerating the string forms FCM may deliver. */
export function readDeepfakeVerdict(value: unknown): DeepfakeVerdict | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const result = record.result;
  if (result !== 'real' && result !== 'fake' && result !== 'silence_timeout') {
    return null;
  }

  const score = typeof record.score === 'number' ? record.score : null;
  const consistency = typeof record.consistency === 'number' ? record.consistency : null;

  return { result, score, consistency };
}
