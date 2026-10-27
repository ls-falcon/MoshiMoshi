/**
 * The self-hosted ringback asset (Spec 009 RF-19).
 *
 * Generated, not committed: a plain dual-tone sine needs no binary in the
 * repository, carries no licensing question, and cannot rot. The output is
 * deterministic, so a deployment always serves the same bytes.
 *
 * Format: 16-bit PCM, mono, 8 kHz — the narrowband telephony format Telnyx plays
 * to the caller. One loop is a 2 s ring followed by 4 s of silence, the standard
 * cadence a caller reads as "still ringing".
 */

export const RINGBACK_TONE_CONTENT_TYPE = 'audio/wav';

const SAMPLE_RATE = 8000;
const BITS_PER_SAMPLE = 16;
const CHANNELS = 1;
/** Two tones a caller reads as a North-American ringback. */
const TONE_HZ = [440, 480] as const;
const TONE_MS = 2000;
const SILENCE_MS = 4000;
/** Full-scale fraction, about -12 dBFS, leaving headroom and avoiding clipping. */
const AMPLITUDE = 0.25;

const BYTES_PER_SAMPLE = (BITS_PER_SAMPLE / 8) * CHANNELS;

/** Builds the ringback WAV bytes. Pure and deterministic. */
export function buildRingbackWav(): Buffer {
  const toneSamples = (SAMPLE_RATE * TONE_MS) / 1000;
  const silenceSamples = (SAMPLE_RATE * SILENCE_MS) / 1000;
  const totalSamples = toneSamples + silenceSamples;
  const dataBytes = totalSamples * BYTES_PER_SAMPLE;

  const buffer = Buffer.alloc(44 + dataBytes);

  const byteRate = SAMPLE_RATE * BYTES_PER_SAMPLE;
  const blockAlign = BYTES_PER_SAMPLE;

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(CHANNELS, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(BITS_PER_SAMPLE, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < toneSamples; i += 1) {
    const t = i / SAMPLE_RATE;
    let sum = 0;
    for (const hz of TONE_HZ) {
      sum += Math.sin(2 * Math.PI * hz * t);
    }
    const value = Math.round((sum / TONE_HZ.length) * AMPLITUDE * 32767);
    buffer.writeInt16LE(value, 44 + i * BYTES_PER_SAMPLE);
  }

  // The trailing silence gap is the zeros `Buffer.alloc` already left in place,
  // which is what makes the clip loop with a proper ring-pause cadence.

  return buffer;
}

/** The bytes served by `GET /telephony/ringback.wav`, built once at boot. */
export const RINGBACK_TONE_WAV = buildRingbackWav();
