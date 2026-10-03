import { readFileSync } from 'fs';
import { join } from 'path';

import { DEFAULT_VAD_CONFIG, VadProcessorService, silenceFrame } from './vad-processor.service';

/**
 * The suite above feeds the processor frames this project generated itself, which
 * is circular: a bug in the synthesizer would be invisible because the detector
 * and its input share an author.
 *
 * `speech-zira-16k.wav` breaks that loop. It is 1.2 s of real synthesized speech
 * (Windows SAPI "Microsoft Zira Desktop", 16 kHz mono 16-bit), the same format
 * Telnyx delivers, and it is the fixture to use if the detector is ever swapped
 * for a neural one.
 *
 * Measured against `@ricky0123/vad-node` (Silero v5, threshold 0.5) on
 * 2026-10-02, for whoever evaluates that swap:
 *
 *   speech-zira-16k.wav        -> SPEECH  (2 segments, 0.06 s of 1.20 s)
 *   speechFrame() synthetic    -> silence  (0 segments)
 *   silenceFrame() synthetic   -> silence  (0 segments)
 *   toneFrame() hiss synthetic -> silence  (0 segments)
 *
 * Two things follow. Silero does recognise this fixture as speech, so it is a
 * usable positive control. But Silero does **not** recognise the synthetic
 * `speechFrame()`, so swapping the detector without replacing these fixtures
 * would break the handoff tests in Task 5 and the gate tests in Task 3. Note also
 * that only ~5% of the clip registers even with relaxed thresholds: SAPI is
 * formant-synthesized and only marginally speech-like to a neural model. A human
 * recording would be a stronger fixture if one becomes available.
 */

const FIXTURE = join(__dirname, '..', 'fixtures', 'speech-zira-16k.wav');
const SAMPLE_RATE = 16000;
const FRAME_SAMPLES = (SAMPLE_RATE * 20) / 1000; // 320, matching VadProcessorService

interface PcmClip {
  samples: Int16Array;
  sampleRate: number;
  channels: number;
  seconds: number;
}

/** Minimal canonical-WAV reader for 16-bit PCM, used only by this spec. */
function readPcmWav(file: string): PcmClip {
  const buffer = readFileSync(file);
  const ascii = (offset: number, length: number): string =>
    buffer.toString('ascii', offset, offset + length);

  if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') {
    throw new Error('fixture is not a RIFF/WAVE file');
  }

  let offset = 12;
  let dataOffset = -1;
  let dataLength = 0;
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;

  while (offset + 8 <= buffer.length) {
    const id = ascii(offset, 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      channels = buffer.readUInt16LE(offset + 10);
      sampleRate = buffer.readUInt32LE(offset + 12);
      bitsPerSample = buffer.readUInt16LE(offset + 22);
    } else if (id === 'data') {
      dataOffset = offset + 8;
      dataLength = size;
    }
    offset += 8 + size + (size % 2);
  }

  if (bitsPerSample !== 16) throw new Error(`fixture must be 16-bit, got ${bitsPerSample}`);

  const count = Math.floor(dataLength / 2);
  const samples = new Int16Array(count);
  for (let i = 0; i < count; i += 1) {
    samples[i] = buffer.readInt16LE(dataOffset + i * 2);
  }

  return { samples, sampleRate, channels, seconds: count / sampleRate };
}

/** Splits a clip into the 20 ms frames the processor consumes. */
function toFrames(clip: PcmClip): Buffer[] {
  const frames: Buffer[] = [];
  const step = FRAME_SAMPLES;
  for (let i = 0; i + step <= clip.samples.length; i += step) {
    const frame = Buffer.alloc(step * 2);
    for (let j = 0; j < step; j += 1) {
      frame.writeInt16LE(clip.samples[i + j], j * 2);
    }
    frames.push(frame);
  }
  return frames;
}

describe('VadProcessorService against recorded audio (Spec 005 RF-2)', () => {
  const clip = readPcmWav(FIXTURE);
  const frames = toFrames(clip);

  it('loads a fixture in the format Telnyx delivers', () => {
    expect(clip.sampleRate).toBe(SAMPLE_RATE);
    expect(clip.channels).toBe(1);
    expect(clip.seconds).toBeGreaterThan(1);
    expect(frames.length).toBeGreaterThan(50);
  });

  it('detects speech in real audio, not only in generated frames (RF-2)', () => {
    const vad = new VadProcessorService(DEFAULT_VAD_CONFIG);

    let detected = false;
    for (const frame of frames) {
      if (vad.process(frame).speech) {
        detected = true;
        break;
      }
    }

    expect(detected).toBe(true);
  });

  it('reports silence for genuine digital silence on the same fixture path', () => {
    const vad = new VadProcessorService(DEFAULT_VAD_CONFIG);

    for (let i = 0; i < frames.length; i += 1) {
      expect(vad.process(silenceFrame(SAMPLE_RATE)).speech).toBe(false);
    }
  });

  it('keeps the fixture out of the retained-audio budget (RF-12)', () => {
    const vad = new VadProcessorService(DEFAULT_VAD_CONFIG);
    for (const frame of frames) {
      vad.process(frame);
    }

    expect(vad.retainedFrameBytes).toBe(0);
  });
});
