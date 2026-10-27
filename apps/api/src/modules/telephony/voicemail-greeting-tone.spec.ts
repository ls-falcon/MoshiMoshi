import { StreamableFile } from '@nestjs/common';

import { VoicemailGreetingToneController } from './voicemail-greeting-tone.controller';
import {
  VOICEMAIL_GREETING_AUDIO_SECONDS,
  VOICEMAIL_GREETING_TONE_CONTENT_TYPE,
  VOICEMAIL_GREETING_TONE_WAV,
  buildVoicemailGreetingWav,
} from './voicemail-greeting-tone';

const HEADER_BYTES = 44;
const BYTES_PER_SAMPLE = 2;

describe('buildVoicemailGreetingWav', () => {
  it('writes a mono 8 kHz 16-bit PCM WAV envelope', () => {
    const wav = buildVoicemailGreetingWav();

    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(wav.subarray(12, 16).toString('ascii')).toBe('fmt ');
    expect(wav.subarray(36, 40).toString('ascii')).toBe('data');
    expect(wav.readUInt32LE(16)).toBe(16); // fmt chunk size
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt32LE(24)).toBe(8000); // sample rate
    expect(wav.readUInt16LE(34)).toBe(16); // bit depth
  });

  it('is self-consistent', () => {
    const wav = buildVoicemailGreetingWav();
    const dataBytes = wav.readUInt32LE(40);

    expect(dataBytes).toBe(VOICEMAIL_GREETING_AUDIO_SECONDS * 8000 * BYTES_PER_SAMPLE);
    expect(wav.byteLength).toBe(HEADER_BYTES + dataBytes);
    expect(wav.readUInt32LE(4)).toBe(36 + dataBytes);
  });

  it('chimes at the start and leaves the rest silent for the caller', () => {
    const wav = buildVoicemailGreetingWav();
    const sample = (index: number) =>
      wav.readInt16LE(HEADER_BYTES + index * BYTES_PER_SAMPLE);

    expect(sample(0)).toBe(0);
    expect(sample(10)).not.toBe(0);
    // The last note ends at 0.4 s; the remaining 4.6 s is the silence the caller
    // speaks over while the recording runs.
    expect(sample(0.5 * 8000)).toBe(0);
    expect(sample(4 * 8000)).toBe(0);
  });

  it('is deterministic, so the module-level constant matches a fresh build', () => {
    expect(buildVoicemailGreetingWav().equals(VOICEMAIL_GREETING_TONE_WAV)).toBe(true);
  });
});

describe('VoicemailGreetingToneController', () => {
  it('serves the generated greeting cue as raw WAV bytes', () => {
    const controller = new VoicemailGreetingToneController();
    const file = controller.tone();

    // A Buffer would be JSON-serialized by the HTTP adapter, so the controller
    // must return a StreamableFile carrying the original bytes.
    expect(file).toBeInstanceOf(StreamableFile);
    expect(file.getHeaders()).toMatchObject({
      type: VOICEMAIL_GREETING_TONE_CONTENT_TYPE,
      length: VOICEMAIL_GREETING_TONE_WAV.byteLength,
    });
    expect(VOICEMAIL_GREETING_TONE_CONTENT_TYPE).toBe('audio/wav');
  });
});
