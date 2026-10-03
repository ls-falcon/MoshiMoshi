/**
 * Signal generators for the acoustic test suites (Spec 006).
 *
 * These live in production code for the same reason Spec 005's frame synthesizers
 * do: the unit tests, the e2e suite, and any future fixture generator must not be
 * able to drift apart in how they describe audio. Every generator emits 16-bit
 * mono PCM at 16 kHz, which is the format Telnyx delivers.
 */

/** Sample rate every generator assumes. */
export const ACOUSTIC_SAMPLE_RATE = 16000;

/** Samples in one 20 ms frame at 16 kHz, matching VadProcessorService. */
export const FRAME_SAMPLES = (ACOUSTIC_SAMPLE_RATE * 20) / 1000; // 320

/** Standard DTMF row frequencies in Hz. */
export const DTMF_LOW_FREQUENCIES = [697, 770, 852, 941] as const;
/** Standard DTMF column frequencies in Hz. */
export const DTMF_HIGH_FREQUENCIES = [1209, 1336, 1477, 1633] as const;

/** Fax and carrier tones that are not speech at all (RF-1, RF-2). */
export const CARRIER_TONE_FREQUENCIES = [1100, 2100, 1750] as const;

function allocate(samples: number): Buffer {
  return Buffer.alloc(samples * 2);
}

function writeSample(buffer: Buffer, index: number, value: number): void {
  const clamped = Math.max(-32768, Math.min(32767, Math.round(value * 32767)));
  buffer.writeInt16LE(clamped, index * 2);
}

/** Exact digital silence. */
export function silenceFrames(count: number): Buffer[] {
  return Array.from({ length: count }, () => allocate(FRAME_SAMPLES));
}

/**
 * A pure tone at `frequencyHz`, optionally mixed with a second frequency.
 *
 * Two frequencies are what makes a DTMF digit possible: a real DTMF tone is the
 * sum of exactly one row and one column frequency, which is why the detector has
 * to test pairs rather than single bins.
 */
export function toneFrame(
  frequencyHz: number,
  { secondFrequencyHz = 0, amplitude = 0.3 } = {},
): Buffer {
  const buffer = allocate(FRAME_SAMPLES);

  for (let i = 0; i < FRAME_SAMPLES; i += 1) {
    const t = i / ACOUSTIC_SAMPLE_RATE;
    let value = Math.sin(2 * Math.PI * frequencyHz * t) * amplitude;
    if (secondFrequencyHz > 0) {
      value += Math.sin(2 * Math.PI * secondFrequencyHz * t) * amplitude;
    }
    writeSample(buffer, i, value);
  }
  return buffer;
}

/** Convenience: the DTMF digit for a row/column index pair, e.g. (0,0) = '1'. */
export function dtmfFrame(rowIndex: number, columnIndex: number): Buffer {
  return toneFrame(DTMF_LOW_FREQUENCIES[rowIndex], {
    secondFrequencyHz: DTMF_HIGH_FREQUENCIES[columnIndex],
  });
}

/** A carrier/fax tone, which is a single frequency and not a valid DTMF pair. */
export function carrierToneFrame(frequencyHz: number): Buffer {
  return toneFrame(frequencyHz, { amplitude: 0.25 });
}

/**
 * A frame of "pre-recorded" speech: a fixed pitch, a fixed harmonic balance, and
 * a flat envelope.
 *
 * This is what synthesised marketing audio actually looks like acoustically —
 * no pitch drift, no syllable-rate variation, no breath noise. Every feature the
 * classifier leans on (pitch variance, flux variance, spectral spread) is
 * deliberately degenerate here, which is the honest way to exercise it.
 */
export function prerecordedFrame(amplitude = 0.2): Buffer {
  const buffer = allocate(FRAME_SAMPLES);
  const f0 = 180;
  for (let i = 0; i < FRAME_SAMPLES; i += 1) {
    const t = i / ACOUSTIC_SAMPLE_RATE;
    const value =
      (Math.sin(2 * Math.PI * f0 * t) +
        0.5 * Math.sin(2 * Math.PI * 2 * f0 * t) +
        0.3 * Math.sin(2 * Math.PI * 3 * f0 * t) +
        0.15 * Math.sin(2 * Math.PI * 4 * f0 * t)) *
      0.25 *
      amplitude;
    writeSample(buffer, i, value);
  }
  return buffer;
}

/**
 * A frame of "human" speech: vibrato and jitter on the pitch, a syllabic
 * envelope, and a harmonic balance that drifts frame to frame.
 *
 * The variance in all three dimensions is the point. Nothing here is a claim
 * about how speech sounds, only that these are the degrees of freedom a
 * synthesiser cannot fake cheaply, and they are exactly what the classifier
 * measures.
 */
export function humanFrame(seed = 0, amplitude = 0.2): Buffer {
  const buffer = allocate(FRAME_SAMPLES);
  // Deterministic pseudo-random walk so tests stay reproducible.
  const wobble = Math.sin(seed * 12.9898) * 43758.5453;
  const drift = (wobble - Math.floor(wobble)) * 2 - 1;
  const f0 = 150 + drift * 35;
  const vibratoDepth = 4 + Math.abs(drift) * 6;
  const syllableRate = 3.5 + Math.abs(drift) * 2;
  const secondHarmonic = 0.35 + (0.5 - wobble % 1) * 0.4;

  for (let i = 0; i < FRAME_SAMPLES; i += 1) {
    const t = i / ACOUSTIC_SAMPLE_RATE;
    const vibrato = 1 + (vibratoDepth / 100) * Math.sin(2 * Math.PI * 5.5 * t);
    const envelope = 0.45 + 0.55 * Math.abs(Math.sin(Math.PI * syllableRate * t));
    const value =
      (Math.sin(2 * Math.PI * f0 * vibrato * t) +
        secondHarmonic * Math.sin(2 * Math.PI * 2 * f0 * vibrato * t) +
        0.2 * Math.sin(2 * Math.PI * 3 * f0 * vibrato * t)) *
      envelope *
      amplitude;
    writeSample(buffer, i, value);
  }
  return buffer;
}

/**
 * Corrupted audio: loud broadband noise with no periodic structure.
 *
 * Deterministic white noise rather than a tone, because a tone still has a
 * fundamental and would be analysed as voiced. This is what a codec artefact
 * looks like to the detector: plenty of energy, nothing to measure.
 */
export function corruptedFrame(): Buffer {
  const buffer = allocate(FRAME_SAMPLES);
  let state = 0x9e3779b9;
  for (let i = 0; i < FRAME_SAMPLES; i += 1) {
    // xorshift keeps it reproducible while remaining flat across the spectrum.
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const noise = ((state >>> 0) / 0xffffffff - 0.5) * 2;
    writeSample(buffer, i, noise * 0.4);
  }
  return buffer;
}
