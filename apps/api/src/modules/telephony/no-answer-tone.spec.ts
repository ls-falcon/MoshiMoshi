import { StreamableFile } from '@nestjs/common';

import { NoAnswerToneController } from './no-answer-tone.controller';
import {
  NO_ANSWER_AUDIO_SECONDS,
  NO_ANSWER_TONE_CONTENT_TYPE,
  NO_ANSWER_TONE_WAV,
  buildNoAnswerWav,
} from './no-answer-tone';

const HEADER_BYTES = 44;
const BYTES_PER_SAMPLE = 2;

describe('buildNoAnswerWav', () => {
  it('writes a mono 8 kHz 16-bit PCM WAV envelope', () => {
    const wav = buildNoAnswerWav();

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

  it('is exactly the announced grace window and self-consistent', () => {
    const wav = buildNoAnswerWav();
    const dataBytes = wav.readUInt32LE(40);

    expect(dataBytes).toBe(NO_ANSWER_AUDIO_SECONDS * 8000 * BYTES_PER_SAMPLE);
    expect(wav.byteLength).toBe(HEADER_BYTES + dataBytes);
    expect(wav.readUInt32LE(4)).toBe(36 + dataBytes);
  });

  it('plays a chime at the start and leaves the rest silent', () => {
    const wav = buildNoAnswerWav();
    const sample = (index: number) =>
      wav.readInt16LE(HEADER_BYTES + index * BYTES_PER_SAMPLE);

    expect(sample(0)).toBe(0);
    expect(sample(10)).not.toBe(0);
    // The last note ends at 1.3 s; the remaining 3.7 s is the silence Telnyx
    // waits through before the backend hangs up.
    expect(sample(1.3 * 8000)).toBe(0);
    expect(sample(4 * 8000)).toBe(0);
  });

  it('is deterministic, so the module-level constant matches a fresh build', () => {
    expect(buildNoAnswerWav().equals(NO_ANSWER_TONE_WAV)).toBe(true);
  });
});

describe('NoAnswerToneController', () => {
  it('serves the generated goodbye asset as raw WAV bytes', () => {
    const controller = new NoAnswerToneController();
    const file = controller.tone();

    // A Buffer would be JSON-serialized by the HTTP adapter, so the controller
    // must return a StreamableFile carrying the original bytes.
    expect(file).toBeInstanceOf(StreamableFile);
    expect(file.getHeaders()).toMatchObject({
      type: NO_ANSWER_TONE_CONTENT_TYPE,
      length: NO_ANSWER_TONE_WAV.byteLength,
    });
    expect(NO_ANSWER_TONE_CONTENT_TYPE).toBe('audio/wav');
  });
});
