/**
 * The self-hosted goodbye asset for an unanswered offer (Spec 009 RF-8, RF-24).
 *
 * Generated, not committed, for the same reasons as the ringback: no binary in
 * the repository, no licensing question, and deterministic bytes on every
 * deployment. The clip is deliberately short: the backend hangs up when it ends,
 * so this is the caller's audible cue that nobody took the call, not hold music.
 *
 * Format: 16-bit PCM, mono, 8 kHz — the narrowband telephony format Telnyx plays
 * to the caller. Three descending notes read as a polite sign-off, followed by
 * silence to fill a 5-second window.
 */

export const NO_ANSWER_TONE_CONTENT_TYPE = 'audio/wav';

const SAMPLE_RATE = 8000;
const BITS_PER_SAMPLE = 16;
const CHANNELS = 1;
/** Full-scale fraction, about -12 dBFS, leaving headroom and avoiding clipping. */
const AMPLITUDE = 0.25;
const BYTES_PER_SAMPLE = (BITS_PER_SAMPLE / 8) * CHANNELS;
/** 5 ms fade per note, long enough to remove the click at either edge. */
const FADE_SAMPLES = 40;

export const NO_ANSWER_AUDIO_SECONDS = 5;

const NOTES = [
  { hz: 660, ms: 350 },
  { hz: 520, ms: 350 },
  { hz: 392, ms: 600 },
] as const;

/** Builds the goodbye WAV bytes. Pure and deterministic. */
export function buildNoAnswerWav(): Buffer {
  const totalSamples = SAMPLE_RATE * NO_ANSWER_AUDIO_SECONDS;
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

  let offset = 44;
  for (const note of NOTES) {
    const samples = (SAMPLE_RATE * note.ms) / 1000;
    for (let i = 0; i < samples; i += 1) {
      const fade = Math.min(1, i / FADE_SAMPLES, (samples - 1 - i) / FADE_SAMPLES);
      const value = Math.round(
        Math.sin((2 * Math.PI * note.hz * i) / SAMPLE_RATE) * fade * AMPLITUDE * 32767,
      );
      buffer.writeInt16LE(value, offset);
      offset += BYTES_PER_SAMPLE;
    }
  }

  // The remainder of the window is the zero-filled silence `Buffer.alloc` left.
  return buffer;
}

/** The bytes served by `GET /telephony/no-answer.wav`, built once at boot. */
export const NO_ANSWER_TONE_WAV = buildNoAnswerWav();
