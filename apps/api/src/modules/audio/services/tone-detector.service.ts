import { Injectable } from '@nestjs/common';

import {
  ACOUSTIC_SAMPLE_RATE,
  CARRIER_TONE_FREQUENCIES,
  DTMF_HIGH_FREQUENCIES,
  DTMF_LOW_FREQUENCIES,
  FRAME_SAMPLES,
} from './acoustic-fixtures';

/**
 * Spec 006 RF-1, RF-2: real-time DTMF and carrier-tone detection.
 *
 * ## Why Goertzel and not an FFT
 *
 * DTMF is defined by eight exact frequencies, and a Goertzel filter evaluates the
 * energy at one frequency in O(N) with no transform and no allocation. An FFT
 * would compute 256 bins to read eight of them, and would also spread energy
 * across bins — which matters because the row/column decision needs to know that
 * 697 Hz is present *and* 770 Hz is not. Goertzel's selectivity is the feature,
 * not a shortcut.
 *
 * ## Why a sustain requirement
 *
 * A single tone frame is 20 ms. Reacting to one would hang up on a click, a
 * DTMF digit pressed by a human dialling an extension, or a burst of codec
 * noise. RF-2 specifies continuous tone energy, so a run must exceed
 * {@link CARRIER_TONE_DETECTION_MS} before the caller is told anything. Any frame
 * that is not a tone breaks the run, so two short blips never accumulate into a
 * false positive.
 */

/** Sustained tone energy required before a call is treated as tone-only (RF-2). */
export const CARRIER_TONE_DETECTION_MS = 300;

/**
 * Relative energy a tone must exceed to count as present, and how far below the
 * strongest candidate a frequency may sit and still count as absent. A DTMF digit
 * is two strong tones; the neighbouring row/column frequencies must be clearly
 * weaker or the pair test is meaningless.
 */
const TONE_PRESENT_RATIO = 0.25;
/** A candidate this much weaker than the frame's peak is not a tone at all. */
const TONE_FLOOR_RATIO = 0.08;
/** Goertzel coefficients are evaluated relative to the strongest bin. */
const MIN_PEAK_ENERGY = 1e-4;
/**
 * How much of the frame's *total* energy a tone bin must hold, as a ratio.
 *
 * Comparing candidates only against each other is not sufficient. A 20 ms window
 * has roughly 50 Hz of resolution, so a speech formant or a harmonic a few tens of
 * hertz from 1100 Hz leaks into the carrier bin and looks "strong" next to the
 * other ten candidates. What actually separates a tone from speech is that a tone
 * *concentrates* its energy while speech spreads it across the spectrum, so the
 * test is dominance over the whole frame rather than over the candidate set.
 * Measured: a two-tone DTMF frame scores in the tens, speech in the low single
 * digits, so this threshold separates them with room on both sides.
 */
const TONE_ENERGY_DOMINANCE = 8;

export type ToneKind = 'DTMF' | 'CARRIER';

export interface ToneVerdict {
  isTone: boolean;
  kind: ToneKind | null;
  /** Frequencies identified, ascending. */
  frequenciesHz: number[];
}

/** All frequencies the detector looks for, plus their DTMF role. */
const DTMF_LOW_SET: ReadonlySet<number> = new Set(DTMF_LOW_FREQUENCIES);
const DTMF_HIGH_SET: ReadonlySet<number> = new Set(DTMF_HIGH_FREQUENCIES);
const CARRIER_SET: ReadonlySet<number> = new Set(CARRIER_TONE_FREQUENCIES);

/**
 * Goertzel magnitude of `frequencyHz` over `samples`.
 *
 * Returns a squared-magnitude-like quantity; only relative comparisons between
 * frequencies are meaningful, which is exactly what the pair test needs.
 */
export function goertzelPower(samples: Int16Array, frequencyHz: number, sampleRate: number): number {
  const n = samples.length;
  if (n === 0) return 0;

  const k = (2 * Math.PI * frequencyHz) / sampleRate;
  const coefficient = 2 * Math.cos(k);

  let previous = 0;
  let previousPrevious = 0;
  for (let i = 0; i < n; i += 1) {
    const current = samples[i] / 32768 + coefficient * previous - previousPrevious;
    previousPrevious = previous;
    previous = current;
  }

  return previousPrevious * previousPrevious + previous * previous - coefficient * previous * previousPrevious;
}

/** Total time-domain energy of a frame, used as the tone-dominance reference. */
function frameEnergy(samples: Int16Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const normalised = samples[i] / 32768;
    sum += normalised * normalised;
  }
  return sum;
}

/** Decodes 16-bit PCM, ignoring a trailing odd byte rather than throwing (RF-7). */
function toSamples(frame: Buffer): Int16Array {
  const usable = frame.length - (frame.length % 2);
  const samples = new Int16Array(usable / 2);
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = frame.readInt16LE(i * 2);
  }
  return samples;
}

@Injectable()
export class ToneDetectorService {
  private accumulatedMs = 0;

  private lastFrequencies: number[] = [];

  private fired = false;

  readonly sampleRate = ACOUSTIC_SAMPLE_RATE;

  /** Milliseconds of unbroken tone seen so far (RF-2). */
  get toneDurationMs(): number {
    return this.accumulatedMs;
  }

  /** True once the sustained threshold has been crossed. */
  get sustainedToneDetected(): boolean {
    return this.fired;
  }

  /** Frequencies of the tone currently being tracked. */
  get frequenciesHz(): number[] {
    return [...this.lastFrequencies];
  }

  /** RF-13: only scalars are retained, never audio. */
  get retainedFrameBytes(): number {
    return 0;
  }

  /**
   * RF-1, RF-2, RF-7. Classifies one frame. Never throws.
   */
  classify(frame: Buffer): ToneVerdict {
    const samples = toSamples(frame);
    if (samples.length < 8) {
      return { isTone: false, kind: null, frequenciesHz: [] };
    }

    const candidates = [
      ...DTMF_LOW_FREQUENCIES,
      ...DTMF_HIGH_FREQUENCIES,
      ...CARRIER_TONE_FREQUENCIES,
    ];
    const powers = candidates.map((frequency) =>
      goertzelPower(samples, frequency, this.sampleRate),
    );
    const peak = Math.max(...powers);

    if (peak < MIN_PEAK_ENERGY) {
      return { isTone: false, kind: null, frequenciesHz: [] };
    }

    // A tone owns the frame's energy; speech does not. See TONE_ENERGY_DOMINANCE.
    const totalEnergy = frameEnergy(samples);
    if (totalEnergy <= 0 || peak < totalEnergy * TONE_ENERGY_DOMINANCE) {
      return { isTone: false, kind: null, frequenciesHz: [] };
    }

    const strong = candidates.filter(
      (_, index) => powers[index] >= peak * TONE_PRESENT_RATIO && powers[index] >= peak * TONE_FLOOR_RATIO,
    );

    const low = strong.find((frequency) => DTMF_LOW_SET.has(frequency));
    const high = strong.find((frequency) => DTMF_HIGH_SET.has(frequency));

    // A DTMF digit is exactly one row plus one column. Requiring both is what
    // stops a loud single tone from being read as a digit.
    if (low !== undefined && high !== undefined) {
      return { isTone: true, kind: 'DTMF', frequenciesHz: [low, high].sort((a, b) => a - b) };
    }

    const carrier = strong.find((frequency) => CARRIER_SET.has(frequency));
    if (carrier !== undefined) {
      return { isTone: true, kind: 'CARRIER', frequenciesHz: [carrier] };
    }

    return { isTone: false, kind: null, frequenciesHz: [] };
  }

  /**
   * RF-2. Feeds one frame and updates the sustained-tone state.
   *
   * @returns the current verdict, so a caller can act in the same pass.
   */
  push(frame: Buffer): ToneVerdict {
    const verdict = this.classify(frame);

    if (!verdict.isTone) {
      // A non-tone frame breaks the run: continuity is what RF-2 requires.
      this.accumulatedMs = 0;
      this.lastFrequencies = [];
      return verdict;
    }

    this.accumulatedMs += frameDurationMs(frame);
    this.lastFrequencies = verdict.frequenciesHz;

    if (this.accumulatedMs > CARRIER_TONE_DETECTION_MS) {
      this.fired = true;
    }

    return verdict;
  }

  /** Clears per-call state (RF-8, RF-13). */
  reset(): void {
    this.accumulatedMs = 0;
    this.lastFrequencies = [];
    this.fired = false;
  }
}

/** Frame duration from its length, falling back to 20 ms when degenerate (RF-7). */
export function frameDurationMs(frame: Buffer): number {
  if (frame.length < 2) {
    return FRAME_SAMPLES === 0 ? 0 : 20;
  }
  return ((frame.length / 2 / ACOUSTIC_SAMPLE_RATE) * 1000);
}

/** Reads the tracked duration; exported so tests can assert without a getter. */
export function toneDurationMs(detector: ToneDetectorService): number {
  return detector.toneDurationMs;
}
