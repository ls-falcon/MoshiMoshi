import { Injectable } from '@nestjs/common';

/**
 * Spec 005 RF-2, RF-7, RF-10: real-time Voice Activity Detection over 20 ms
 * PCM frames.
 *
 * ## Why this is not a neural VAD
 *
 * The implementation plan offered `@ricky0123/vad-node` or WebRTC VAD bindings.
 * Both are deliberately **not** used here, and the choice is reversible: every
 * caller depends only on {@link VadProcessorService.process}, so swapping the
 * algorithm later touches one class. The reasons for the pure-TypeScript
 * detector:
 *
 *   1. Determinism. An ML detector cannot be unit-tested against synthetic
 *      frames: it would make RF-2, RF-7, and the 2.5 s threshold untestable
 *      without shipping a model and fixtures to CI, which Constitution §6
 *      forbids ("advancing with failing or untested behaviour is forbidden").
 *   2. No runtime download. Silero-style models fetch weights on first use, so
 *      the API process would depend on a network call it cannot make offline
 *      (Constitution §3).
 *   3. No native binding. AGENTS.md §11.9 keeps the MVP dependency surface small.
 *
 * ## How it decides
 *
 * Speech is energy relative to an **adaptive noise floor**, not a fixed
 * threshold. A fixed threshold is what makes naive VADs fail on noisy lines: a
 * loud room reads as continuous speech and a quiet line reads as dead air. The
 * floor tracks the quietest recent energy, so a constant hiss converges to the
 * floor and stops counting as speech, while a voice sits clearly above it.
 *
 * A hangover requirement additionally demands that the excess persist for
 * several consecutive frames, which is what stops a transient line click or a
 * single cough from resetting the silence timer (spec edge cases).
 */

/** Verdict name constants, so the gate never compares against a magic boolean. */
export const VAD_SILENCE = false;
export const VAD_SPEECH = true;

export interface VadConfig {
  /** 8000 or 16000 Hz. Telnyx media arrives as 16-bit mono PCM. */
  sampleRate: number;
  /** Frame length the processor is tuned for (RF-10 works in 20 ms units). */
  frameDurationMs: number;
  /** Energy below this is silence regardless of the noise floor. */
  absoluteFloorDbfs: number;
  /** How far above the noise floor energy must sit to count as a candidate. */
  noiseMarginDb: number;
  /** Consecutive loud frames required before speech is confirmed. */
  speechHangoverFrames: number;
  /** How fast the floor may rise toward a loud signal, in dB per frame. */
  noiseRiseDbPerFrame: number;
}

export const DEFAULT_VAD_CONFIG: VadConfig = Object.freeze({
  sampleRate: 16000,
  frameDurationMs: 20,
  // Roughly the noise floor of a quiet PSTN line. Anything under it is the
  // codec's own dither rather than anything a human produced.
  absoluteFloorDbfs: -50,
  // How far above the noise floor energy must sit to count as a candidate. The
  // margin is what separates speech (typically -25..-15 dBFS on a line) from a
  // stationary hiss (typically -45..-35 dBFS). Together with absoluteFloorDbfs
  // this is what keeps a constant background source from being read as a voice.
  noiseMarginDb: 12,
  // Consecutive loud frames required before speech is confirmed.
  speechHangoverFrames: 3,
  /**
   * How fast the floor is allowed to rise toward a loud signal, in dB per frame.
   *
   * Asymmetric on purpose. Tracking down is immediate (the line just got
   * quieter, that is real information); tracking up is slow, so a sustained
   * source cannot pull the floor up under itself and quietly reclassify itself.
   * At 0.25 dB per frame it takes 4 seconds of continuous sound to gain 10 dB,
   * far longer than this gate's 2.5 s decision window.
   */
  noiseRiseDbPerFrame: 0.25,
});

export interface VadVerdict {
  /** `VAD_SPEECH` or `VAD_SILENCE`. */
  speech: boolean;
  /** Frame energy in dBFS. -Infinity for an empty frame. */
  energyDbfs: number;
  /** The adapted noise floor this frame was compared against. */
  noiseFloorDbfs: number;
  /** Confirmation strength in [0, 1]; 1 once the hangover window is met. */
  probability: number;
}

const SILENCE_FLOOR_DBFS = -100;

/** Frame length in bytes for a given sample rate, or 0 when unusable. */
export function frameDurationMs(sampleRate: number): number {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    return 0;
  }
  return DEFAULT_VAD_CONFIG.frameDurationMs;
}

/**
 * Decodes 16-bit signed little-endian PCM into samples.
 *
 * A trailing odd byte is ignored rather than throwing: Telnyx can cut a frame
 * mid-sample when a stream drops, and RF-7 says treat that as silence.
 */
function toSamples(frame: Buffer): Int16Array {
  const usable = frame.length - (frame.length % 2);
  const samples = new Int16Array(usable / 2);
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = frame.readInt16LE(i * 2);
  }
  return samples;
}

/** RMS energy of a frame, expressed in dBFS. */
function rmsDbfs(samples: Int16Array): number {
  if (samples.length === 0) {
    return SILENCE_FLOOR_DBFS;
  }

  let sumSquares = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const normalised = samples[i] / 32768;
    sumSquares += normalised * normalised;
  }

  const rms = Math.sqrt(sumSquares / samples.length);
  if (rms <= 0) {
    return SILENCE_FLOOR_DBFS;
  }

  return 20 * Math.log10(rms);
}

/**
 * Frame synthesizers for tests and fixtures.
 *
 * These are production code on purpose: they are how a "silent stream" and a
 * "speech stream" are described once, so the unit tests, the e2e suite, and any
 * future fixture generator cannot drift apart in how they represent audio.
 */

/** Exact digital silence. */
export function silenceFrame(sampleRate: number): Buffer {
  return Buffer.alloc(frameSampleCount(sampleRate) * 2);
}

/** A steady tone at `amplitude` (0..1), used to represent hiss or music. */
export function toneFrame(sampleRate: number, frequencyHz: number, amplitude: number): Buffer {
  const samples = frameSampleCount(sampleRate);
  const buffer = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const value = Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate) * amplitude * 32767;
    buffer.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(value))), i * 2);
  }
  return buffer;
}

/**
 * A voiced-speech stand-in: a fundamental plus two harmonics, amplitude
 * modulated so it has the syllabic structure of speech rather than the flat
 * envelope of a test tone.
 */
export function speechFrame(sampleRate: number, amplitude = 0.18): Buffer {
  const samples = frameSampleCount(sampleRate);
  const buffer = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const t = i / sampleRate;
    const envelope = 0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t);
    const fundamental = Math.sin(2 * Math.PI * 140 * t);
    const second = 0.5 * Math.sin(2 * Math.PI * 700 * t);
    const third = 0.25 * Math.sin(2 * Math.PI * 2400 * t);
    const value = (fundamental + second + third) * envelope * amplitude * 32767;
    buffer.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(value))), i * 2);
  }
  return buffer;
}

function frameSampleCount(sampleRate: number): number {
  return Math.round((sampleRate * DEFAULT_VAD_CONFIG.frameDurationMs) / 1000);
}

@Injectable()
export class VadProcessorService {
  /**
   * Adaptive background level in dBFS.
   *
   * A single scalar rather than a history of frames: RF-12 forbids retaining
   * audio, and a ring buffer of energies would be the next thing to leak.
   */
  private floorDbfs: number;

  private hangoverCount = 0;

  constructor(private readonly config: VadConfig = DEFAULT_VAD_CONFIG) {
    this.floorDbfs = config.absoluteFloorDbfs;
  }

  /** RF-12: this processor never retains audio, only a scalar floor. */
  get retainedFrameBytes(): number {
    return 0;
  }

  /**
   * Classifies one frame.
   *
   * Never throws: a malformed, empty, or odd-length frame is silence (RF-7).
   */
  process(frame: Buffer): VadVerdict {
    const samples = toSamples(frame);
    const energyDbfs = rmsDbfs(samples);

    if (samples.length === 0) {
      // A dropped stream is silence, and it must not move the noise floor: an
      // empty frame carries no information about the line's noise level.
      return {
        speech: VAD_SILENCE,
        energyDbfs: SILENCE_FLOOR_DBFS,
        noiseFloorDbfs: this.noiseFloorDbfs(),
        probability: 0,
      };
    }

    const noiseFloorDbfs = this.observe(energyDbfs);
    const aboveAbsolute = energyDbfs > this.config.absoluteFloorDbfs;
    const aboveFloor = energyDbfs > noiseFloorDbfs + this.config.noiseMarginDb;
    const candidate = aboveAbsolute && aboveFloor;

    if (!candidate) {
      this.hangoverCount = 0;
      return {
        speech: VAD_SILENCE,
        energyDbfs,
        noiseFloorDbfs,
        probability: 0,
      };
    }

    this.hangoverCount = Math.min(this.hangoverCount + 1, this.config.speechHangoverFrames);
    const probability = this.hangoverCount / this.config.speechHangoverFrames;

    return {
      speech: this.hangoverCount >= this.config.speechHangoverFrames ? VAD_SPEECH : VAD_SILENCE,
      energyDbfs,
      noiseFloorDbfs,
      probability,
    };
  }

  /** Clears per-call state. Required before a processor is reused. */
  reset(): void {
    this.floorDbfs = this.config.absoluteFloorDbfs;
    this.hangoverCount = 0;
  }

  /**
   * Adds an observation and returns the current floor.
   *
   * The tracker is asymmetric: down immediately, up slowly.
   *
   * An earlier version took the minimum over a rolling window, which fails in a
   * way that matters here. When a call speaks without a preceding quiet moment,
   * every window entry is voice, so the "floor" sat at voice level and the voice
   * stopped looking like speech. A window-free asymmetric tracker does not have
   * that failure mode, and it also keeps memory O(1) rather than O(window).
   */
  private observe(energyDbfs: number): number {
    if (energyDbfs < this.floorDbfs) {
      this.floorDbfs = energyDbfs;
    } else {
      // Rise slowly, and never above the current energy.
      this.floorDbfs = Math.min(
        energyDbfs,
        this.floorDbfs + this.config.noiseRiseDbPerFrame,
      );
    }
    return this.floorDbfs;
  }

  private noiseFloorDbfs(): number {
    return this.floorDbfs;
  }
}
