import { Injectable } from '@nestjs/common';

import type { AcousticSnapshot } from './acoustic-feature-extractor.service';

/**
 * Spec 006 RF-3, RF-8, RF-10: turns acoustic features into a pre-recorded-audio
 * confidence score.
 *
 * ## How the score is built
 *
 * Three normalised signals are combined, each in [0, 1] where 1 means "more
 * machine-like":
 *
 *   - **pitchStability** — 1 when pitch barely moves. Pre-recorded and
 *     synthesised speech sits on one note; live speech drifts constantly.
 *   - **spectralFluxStability** — 1 when the spectrum barely changes. A recording
 *     has a repeatable, smooth timbre trajectory; live speech stops reshapes its
 *     spectrum with every consonant.
 *   - **tonalness** — 1 when the spectrum is narrow and tonal. Synthesis produces
 *     few fricatives, so it stays harmonic where speech goes noisy.
 *
 * `voicedFrameRatio` and `harmonicity` are deliberately **not** weighted. Both
 * score 1.0 and ~0.7 respectively for pre-recorded *and* live speech in
 * measurement, so they carry no signal and including them would only dilute the
 * two that do. They stay on the snapshot for Spec 008 to use.
 *
 * ## Calibration, honestly stated
 *
 * The scales below are calibrated against synthetic signals whose degeneracy is
 * known by construction, and they separate them by a wide margin. Real marketing
 * recordings have *some* intonation, so they will score lower than the synthetic
 * case; the threshold is deliberately close to 0.80 with that in mind. Real
 * calibration needs labelled real-world audio, which this repository does not
 * have. See the note in `docs/specs/006-robocall-detection/tasks.md`.
 */

/** RF-10: the exact threshold. At or above this the call is pre-recorded. */
export const ROBOCALL_CONFIDENCE_THRESHOLD = 0.8;

/** Variance in Hz² at which live pitch drift is considered maximal. */
const PITCH_VARIANCE_SCALE = 120;
/** Spectral-flux variance at which live spectral change is considered maximal. */
const FLUX_VARIANCE_SCALE = 60;
/** Spectral flatness below which a frame counts as fully tonal. */
const TONAL_FLATNESS_CEILING = 0.35;
/** Share of frames that must carry a pitch estimate for the audio to be scored. */
const MIN_VOICED_FRAME_RATIO = 0.5;
/** Mean voicing floor; below this the audio is treated as unanalysable (RF-7). */
const MIN_HARMONICITY = 0.1;

const PITCH_STABILITY_WEIGHT = 0.4;
const FLUX_STABILITY_WEIGHT = 0.35;
const TONALNESS_WEIGHT = 0.25;

export type RobocallVerdict = 'ROBOCALL' | 'HUMAN';

export interface RobocallSignals {
  pitchStability: number;
  spectralFluxStability: number;
  tonalness: number;
}

export interface ClassificationResult {
  verdict: RobocallVerdict;
  /** Normalized confidence that the audio is pre-recorded, 0..1. */
  confidence: number;
  signals: RobocallSignals;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/** Scales a variance into a 0..1 "how stable" figure. */
function stability(variance: number, scale: number): number {
  return clamp01(1 - variance / scale);
}

@Injectable()
export class RobocallClassifierService {
  /** RF-13: scoring reads scalars; no audio is ever held. */
  get retainedFrameBytes(): number {
    return 0;
  }

  /** The three normalised signals, exposed for diagnostics and tests. */
  signals(snapshot: AcousticSnapshot): RobocallSignals {
    return {
      pitchStability: stability(snapshot.pitchVariance, PITCH_VARIANCE_SCALE),
      spectralFluxStability: stability(snapshot.spectralFluxVariance, FLUX_VARIANCE_SCALE),
      tonalness: clamp01((TONAL_FLATNESS_CEILING - snapshot.spectralFlatness) / TONAL_FLATNESS_CEILING),
    };
  }

  /** RF-3, RF-10: weighted confidence that the audio is pre-recorded, 0..1. */
  score(snapshot: AcousticSnapshot): number {
    // RF-7: absence of audio is never evidence of a machine.
    //
    // Silence is trivially "stable" — pitch and flux variance are both exactly
    // zero — so without this gate a silent stream scores a perfect 1.0 and the
    // call would be hung up on. Voicing is a poor *discriminator* between a
    // recording and a person, but it is an excellent *presence* check, which is
    // the role it is given here. Claiming 0.0 when nothing was analysable is the
    // safe direction: it routes the call to human screening, never the reverse.
    if (!this.hasVoiceEvidence(snapshot)) {
      return 0;
    }

    const { pitchStability, spectralFluxStability, tonalness } = this.signals(snapshot);

    return clamp01(
      PITCH_STABILITY_WEIGHT * pitchStability +
        FLUX_STABILITY_WEIGHT * spectralFluxStability +
        TONALNESS_WEIGHT * tonalness,
    );
  }

  /** Was there analysable voice at all? Gates scoring; does not discriminate. */
  private hasVoiceEvidence(snapshot: AcousticSnapshot): boolean {
    return (
      snapshot.framesAnalyzed > 0 &&
      snapshot.voicedFrameRatio >= MIN_VOICED_FRAME_RATIO &&
      snapshot.harmonicity >= MIN_HARMONICITY
    );
  }

  /**
   * RF-3: applies the threshold to a score.
   *
   * RF-10 and the edge case both require exactly 0.80 to count as pre-recorded,
   * hence `>=` and not `>`.
   */
  classifyScore(confidence: number): RobocallVerdict {
    return confidence >= ROBOCALL_CONFIDENCE_THRESHOLD ? 'ROBOCALL' : 'HUMAN';
  }

  /** RF-3: full classification with the score and the signals behind it. */
  classify(snapshot: AcousticSnapshot): ClassificationResult {
    const confidence = this.score(snapshot);

    return {
      verdict: this.classifyScore(confidence),
      confidence,
      signals: this.signals(snapshot),
    };
  }
}
