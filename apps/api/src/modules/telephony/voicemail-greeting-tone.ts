/**
 * The self-hosted greeting cue for a call handed to the mailbox (Spec 019 RF-5).
 *
 * Generated, not committed, for the same reasons as the ringback: no binary in
 * the repository, no licensing question, and deterministic bytes on every
 * deployment. Telnyx fetches it by URL, so an operator can point
 * `VOICEMAIL_GREETING_URL` at this route or at their own recorded greeting; a
 * spoken greeting is the production asset, and this chime is the default cue
 * that keeps local testing audible.
 *
 * Format: 16-bit PCM, mono, 8 kHz — the narrowband telephony format Telnyx plays
 * to the caller. A short descending chime marks the start of the recording; the
 * rest of the window is silence, so the caller starts speaking over quiet rather
 * than over tones.
 */

export const VOICEMAIL_GREETING_TONE_CONTENT_TYPE = 'audio/wav';

const SAMPLE_RATE = 8000;
const BITS_PER_SAMPLE = 16;
const CHANNELS = 1;
/** Full-scale fraction, about -12 dBFS, leaving headroom and avoiding clipping. */
const AMPLITUDE = 0.25;
const BYTES_PER_SAMPLE = (BITS_PER_SAMPLE / 8) * CHANNELS;
/** 5 ms fade per note, long enough to remove the click at either edge. */
const FADE_SAMPLES = 40;

export const VOICEMAIL_GREETING_AUDIO_SECONDS = 5;

const NOTES = [
  { hz: 880, ms: 200 },
  { hz: 660, ms: 200 },
] as const;

/** Builds the greeting WAV bytes. Pure and deterministic. */
export function buildVoicemailGreetingWav(): Buffer {
  const totalSamples = SAMPLE_RATE * VOICEMAIL_GREETING_AUDIO_SECONDS;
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

/** The bytes served by `GET /telephony/voicemail-greeting.wav`, built once at boot. */
export const VOICEMAIL_GREETING_TONE_WAV = buildVoicemailGreetingWav();
