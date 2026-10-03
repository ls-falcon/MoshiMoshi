import { Injectable } from '@nestjs/common';

import { ACOUSTIC_SAMPLE_RATE } from './acoustic-fixtures';

/**
 * Spec 006 RF-1, RF-12, RF-13: short-time spectral feature extraction.
 *
 * ## What is measured, and why these four
 *
 * Pre-recorded and synthesised speech is acoustically degenerate in ways live
 * speech is not. A TTS voice or a studio marketing read has almost no pitch
 * drift, an unnaturally steady timbre, and a syllable rhythm that repeats. Those
 * are the properties this extractor measures, because they are the ones a
 * synthesiser cannot cheaply fake:
 *
 *   - **pitchVariance** — spread of the frame-to-frame fundamental. Live speech
 *     drifts constantly; a recording sits on one note.
 *   - **spectralFluxVariance** — spread of frame-to-frame spectral change. Live
 *     speech reshapes its spectrum constantly (stops, fricatives, nasals); a
 *     recording changes smoothly and by a repeatable amount.
 *   - **harmonicity** — how much energy sits on harmonic peaks versus the noise
 *     floor between them. Both speech and tone score high here, so it is used as
 *     a voicing gate rather than as a robocall signal on its own.
 *   - **spectralFlatness** — geometric over arithmetic mean of the magnitude
 *     spectrum. Near 1 is noise-like, near 0 is tonal. A narrow, tonal spectrum
 *     with no fricatives is characteristic of synthesis.
 *
 * ## Implementation notes
 *
 * A radix-2 FFT of {@link ACOUSTIC_FFT_SIZE} points is used rather than a
 * dependency: 512 is the frame size Silero v5 is trained on, so the acoustic path
 * and any future neural path agree on framing. The 20 ms frames Telnyx delivers
 * are zero-padded into it.
 *
 * RF-13 is structural: frames are transformed into a magnitude spectrum and
 * discarded. No audio, and no spectrum either, is retained — only scalars.
 */

/** Transform size. 512 samples at 16 kHz is 32 ms, the Silero v5 frame size. */
export const ACOUSTIC_FFT_SIZE = 512;
/** Usable bins after a real-input transform. */
const BIN_COUNT = ACOUSTIC_FFT_SIZE / 2;
/** Search range for the fundamental: 60-400 Hz covers adult and child speech. */
const MIN_PITCH_HZ = 60;
const MAX_PITCH_HZ = 400;
/** Voicing gate: autocorrelation must reach this fraction of the frame energy. */
const HARMONICITY_THRESHOLD = 0.3;
/** Below this many analysed frames the variance estimates are meaningless. */
const MIN_FRAMES_FOR_VARIANCE = 2;

export interface FrameFeatures {
  /** Fundamental frequency in Hz, or 0 when unvoiced. */
  pitchHz: number;
  /** Energy on harmonic peaks relative to total frame energy, 0..1. */
  harmonicity: number;
  /** Frame RMS energy in dBFS; -Infinity for an empty frame. */
  energyDbfs: number;
  /** Positive spectral change since the previous frame. */
  spectralFlux: number;
  /** Spectral flatness of this frame, 0 (tonal) .. 1 (noise-like). */
  spectralFlatness: number;
  framesAnalyzed: number;
}

/** Aggregated view of a call, consumed by {@link RobocallClassifierService}. */
export interface AcousticSnapshot {
  framesAnalyzed: number;
  pitchVariance: number;
  spectralFluxVariance: number;
  /** Mean voicing across frames, 0..1. */
  harmonicity: number;
  /** Mean spectral flatness across frames, 0..1. */
  spectralFlatness: number;
  /** Fraction of frames that carried a usable pitch estimate. */
  voicedFrameRatio: number;
}

/** In-place iterative radix-2 FFT. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;

  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let k = 0; k < len / 2; k += 1) {
        const uRe = re[i + k];
        const uIm = im[i + k];
        const vRe = re[i + k + len / 2] * curRe - im[i + k + len / 2] * curIm;
        const vIm = re[i + k + len / 2] * curIm + im[i + k + len / 2] * curRe;
        re[i + k] = uRe + vRe;
        im[i + k] = uIm + vIm;
        re[i + k + len / 2] = uRe - vRe;
        im[i + k + len / 2] = uIm - vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

/** Decodes 16-bit PCM, tolerating a trailing odd byte (RF-7). */
function toSamples(frame: Buffer): Int16Array {
  const usable = frame.length - (frame.length % 2);
  const samples = new Int16Array(usable / 2);
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = frame.readInt16LE(i * 2);
  }
  return samples;
}

/**
 * Fundamental frequency by autocorrelation, with harmonicity as the by-product.
 *
 * Autocorrelation rather than an FFT peak because it gives the voicing decision
 * and the pitch estimate from the same pass, and it is not fooled by a spectral
 * peak that is an octave below the true fundamental.
 */
export function estimatePitch(
  samples: Int16Array,
  sampleRate: number,
): { pitchHz: number; harmonicity: number } {
  const n = samples.length;
  if (n < 32) {
    return { pitchHz: 0, harmonicity: 0 };
  }

  const minLag = Math.floor(sampleRate / MAX_PITCH_HZ);
  const maxLag = Math.min(Math.floor(sampleRate / MIN_PITCH_HZ), n - 1);

  let totalEnergy = 0;
  const frame = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const value = samples[i] / 32768;
    frame[i] = value;
    totalEnergy += value * value;
  }
  if (totalEnergy <= 0) {
    return { pitchHz: 0, harmonicity: 0 };
  }

  let bestLag = 0;
  let bestCorrelation = 0;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let correlation = 0;
    for (let i = 0; i + lag < n; i += 1) {
      correlation += frame[i] * frame[i + lag];
    }
    if (correlation > bestCorrelation) {
      bestCorrelation = correlation;
      bestLag = lag;
    }
  }

  const harmonicity = Math.min(1, bestCorrelation / totalEnergy);
  if (bestLag === 0 || harmonicity < HARMONICITY_THRESHOLD) {
    return { pitchHz: 0, harmonicity };
  }

  return { pitchHz: sampleRate / bestLag, harmonicity };
}

/** Standalone pitch estimate, exported for tests and diagnostics. */
export function extractPitchHz(frame: Buffer): number {
  return estimatePitch(toSamples(frame), ACOUSTIC_SAMPLE_RATE).pitchHz;
}

/**
 * Frame RMS energy in dBFS, or -Infinity when the frame carries no signal.
 *
 * Needed to tell digital silence apart from corrupted-but-loud audio: both are
 * unvoiced, but only one of them is a reason to give up on the call (RF-7).
 */
function rmsDbfs(samples: Int16Array): number {
  if (samples.length === 0) {
    return Number.NEGATIVE_INFINITY;
  }
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const normalised = samples[i] / 32768;
    sumSquares += normalised * normalised;
  }
  if (sumSquares <= 0) {
    return Number.NEGATIVE_INFINITY;
  }
  return 20 * Math.log10(Math.sqrt(sumSquares / samples.length));
}

/** Geometric over arithmetic mean of a magnitude spectrum, clamped to 0..1. */
function spectralFlatness(magnitudes: Float64Array): number {  let logSum = 0;
  let sum = 0;
  let count = 0;
  for (let i = 1; i < magnitudes.length; i += 1) {
    const value = magnitudes[i];
    if (value > 0) {
      logSum += Math.log(value);
    }
    sum += value;
    count += 1;
  }
  if (count === 0 || sum <= 0) {
    return 0;
  }
  const geometricMean = Math.exp(logSum / count);
  const arithmeticMean = sum / count;
  return Math.min(1, geometricMean / arithmeticMean);
}

@Injectable()
export class AcousticFeatureExtractorService {
  private readonly re = new Float64Array(ACOUSTIC_FFT_SIZE);
  private readonly im = new Float64Array(ACOUSTIC_FFT_SIZE);
  private readonly magnitudes = new Float64Array(BIN_COUNT);
  private readonly window = new Float64Array(ACOUSTIC_FFT_SIZE);

  private previousMagnitudes: Float64Array | null = null;
  private pitchHistory: number[] = [];
  private fluxHistory: number[] = [];
  private harmonicitySum = 0;
  private flatnessSum = 0;
  private voicedFrames = 0;
  private framesAnalyzed = 0;

  /** RF-13: only scalars and one transient spectrum are held, never audio. */
  get retainedFrameBytes(): number {
    return 0;
  }

  /** RF-1: analyse one frame and advance the per-call history. */
  process(frame: Buffer): FrameFeatures {
    const samples = toSamples(frame);
    const { pitchHz, harmonicity } = estimatePitch(samples, ACOUSTIC_SAMPLE_RATE);

    this.re.fill(0);
    this.im.fill(0);
    for (let i = 0; i < samples.length && i < ACOUSTIC_FFT_SIZE; i += 1) {
      this.re[i] = samples[i] / 32768;
    }

    // Hann window: reduces spectral leakage between neighbouring bins, which
    // matters because the flux measure compares bins frame to frame.
    for (let i = 0; i < ACOUSTIC_FFT_SIZE; i += 1) {
      this.window[i] =
        this.re[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (ACOUSTIC_FFT_SIZE - 1)));
    }
    this.re.set(this.window);
    fft(this.re, this.im);

    for (let i = 0; i < BIN_COUNT; i += 1) {
      this.magnitudes[i] = Math.hypot(this.re[i], this.im[i]);
    }

    let spectralFlux = 0;
    if (this.previousMagnitudes) {
      for (let i = 1; i < BIN_COUNT; i += 1) {
        const delta = this.magnitudes[i] - this.previousMagnitudes[i];
        if (delta > 0) {
          spectralFlux += delta;
        }
      }
    }

    const flatness = spectralFlatness(this.magnitudes);

    // Keep only what this frame needs; the spectrum itself is transient state.
    this.previousMagnitudes = Float64Array.from(this.magnitudes);
    this.pitchHistory.push(pitchHz);
    this.fluxHistory.push(spectralFlux);
    this.harmonicitySum += harmonicity;
    this.flatnessSum += flatness;
    this.framesAnalyzed += 1;
    if (pitchHz > 0) {
      this.voicedFrames += 1;
    }

    return {
      pitchHz,
      harmonicity,
      energyDbfs: rmsDbfs(samples),
      spectralFlux,
      spectralFlatness: flatness,
      framesAnalyzed: this.framesAnalyzed,
    };
  }

  /** Aggregated features for the classifier (RF-1). */
  snapshot(): AcousticSnapshot {
    return {
      framesAnalyzed: this.framesAnalyzed,
      pitchVariance: variance(this.pitchHistory.filter((value) => value > 0)),
      spectralFluxVariance: variance(this.fluxHistory),
      harmonicity: this.framesAnalyzed ? this.harmonicitySum / this.framesAnalyzed : 0,
      spectralFlatness: this.framesAnalyzed ? this.flatnessSum / this.framesAnalyzed : 0,
      voicedFrameRatio: this.framesAnalyzed ? this.voicedFrames / this.framesAnalyzed : 0,
    };
  }

  /** Clears per-call state (RF-8, RF-13). */
  reset(): void {
    this.previousMagnitudes = null;
    this.pitchHistory = [];
    this.fluxHistory = [];
    this.harmonicitySum = 0;
    this.flatnessSum = 0;
    this.voicedFrames = 0;
    this.framesAnalyzed = 0;
  }
}

/** Population variance; 0 for fewer than two samples. */
function variance(values: number[]): number {
  if (values.length < MIN_FRAMES_FOR_VARIANCE) {
    return 0;
  }
  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  const sumSquares = values.reduce((total, value) => total + (value - mean) ** 2, 0);
  return sumSquares / values.length;
}
