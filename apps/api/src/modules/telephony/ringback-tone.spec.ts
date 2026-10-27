import { StreamableFile } from '@nestjs/common';

import { RingbackToneController } from './ringback-tone.controller';
import { RINGBACK_TONE_CONTENT_TYPE, RINGBACK_TONE_WAV, buildRingbackWav } from './ringback-tone';

const HEADER_BYTES = 44;
const BYTES_PER_SAMPLE = 2;

describe('buildRingbackWav', () => {
  it('writes a mono 8 kHz 16-bit PCM WAV envelope', () => {
    const wav = buildRingbackWav();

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

  it('is exactly 2 s of tone plus 4 s of silence, and self-consistent', () => {
    const wav = buildRingbackWav();
    const dataBytes = wav.readUInt32LE(40);

    expect(dataBytes).toBe(6 * 8000 * BYTES_PER_SAMPLE);
    expect(wav.byteLength).toBe(HEADER_BYTES + dataBytes);
    expect(wav.readUInt32LE(4)).toBe(36 + dataBytes);
  });

  it('rings during the tone window and is silent during the gap', () => {
    const wav = buildRingbackWav();
    const sample = (index: number) => wav.readInt16LE(HEADER_BYTES + index * BYTES_PER_SAMPLE);

    expect(sample(0)).toBe(0);
    expect(sample(10)).not.toBe(0);
    // First sample of the silence gap (2 s in), and well inside it, are zero.
    expect(sample(2 * 8000)).toBe(0);
    expect(sample(2 * 8000 + 4000)).toBe(0);
  });

  it('is deterministic, so the module-level constant matches a fresh build', () => {
    expect(buildRingbackWav().equals(RINGBACK_TONE_WAV)).toBe(true);
  });
});

describe('RingbackToneController', () => {
  it('serves the generated ringback asset as raw WAV bytes', () => {
    const controller = new RingbackToneController();
    const file = controller.tone();

    expect(file).toBeInstanceOf(StreamableFile);
    expect(file.getHeaders()).toMatchObject({
      type: RINGBACK_TONE_CONTENT_TYPE,
      length: RINGBACK_TONE_WAV.byteLength,
    });
    expect(RINGBACK_TONE_CONTENT_TYPE).toBe('audio/wav');
  });
});
