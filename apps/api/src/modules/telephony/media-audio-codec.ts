/**
 * Spec 005 RF-2, Spec 006 RF-1: normalize the codec Telnyx actually streams into
 * the canonical 16-bit linear PCM at 16 kHz the audio DSP is built for.
 *
 * ## Why this exists
 *
 * `TelnyxCallControlService.startStreaming` asks for `stream_codec: 'L16'`, but
 * Telnyx only transcodes inbound streaming between PCMU and PCMA. An inbound
 * PSTN call is always G.711, so when transcoding to L16 is not possible Telnyx
 * falls back to the call's own codec and streams PCMU (8-bit mu-law at 8 kHz).
 * `VadProcessorService` and the acoustic DSP decode 16-bit PCM, so the raw mu-law
 * bytes read as noise and the silence gate never confirms speech.
 *
 * The fix is to decode G.711 here, at the transport boundary, so every
 * `call:frame` downstream is the 16 kHz PCM the DSP has always assumed. The
 * decoded 8 kHz signal is upsampled ×2 by linear interpolation: a G.711 stream is
 * band-limited to 4 kHz, so no information sits in the 4-8 kHz band and the
 * interpolation is faithful, while keeping every existing 16 kHz constant and
 * fixture valid.
 *
 * Everything here is a pure function: no state, no I/O, no retention.
 */

/** Sample rate the audio DSP (VAD, acoustic extractor, tone detector) assumes. */
export const CANONICAL_SAMPLE_RATE = 16000;

/** Encodings this module can turn into canonical PCM. */
export const SUPPORTED_ENCODINGS: ReadonlySet<string> = new Set(['PCMU', 'PCMA', 'L16']);

/**
 * μ-law (G.711) decode, per ITU-T G.711 / the canonical `ulaw2linear` reference.
 */
function decodeMulawSample(byte: number): number {
  const value = ~byte & 0xff;
  const exponent = (value & 0x70) >> 4;
  const magnitude = (((value & 0x0f) << 3) + 0x84) << exponent;
  return (value & 0x80) !== 0 ? 0x84 - magnitude : magnitude - 0x84;
}

/** A-law (G.711) decode, per ITU-T G.711 / the canonical `alaw2linear` reference. */
function decodeAlawSample(byte: number): number {
  const value = byte ^ 0x55;
  const exponent = (value & 0x70) >> 4;
  let magnitude = (value & 0x0f) << 4;

  if (exponent === 0) {
    magnitude += 8;
  } else if (exponent === 1) {
    magnitude += 0x108;
  } else {
    magnitude += 0x108;
    magnitude <<= exponent - 1;
  }

  return (value & 0x80) !== 0 ? magnitude : -magnitude;
}

/** Decodes a μ-law byte string into 16-bit signed PCM samples. */
export function mulawToPcm16(buffer: Buffer): Int16Array {
  const samples = new Int16Array(buffer.length);
  for (let i = 0; i < buffer.length; i += 1) {
    samples[i] = decodeMulawSample(buffer[i]);
  }
  return samples;
}

/** Decodes an A-law byte string into 16-bit signed PCM samples. */
export function alawToPcm16(buffer: Buffer): Int16Array {
  const samples = new Int16Array(buffer.length);
  for (let i = 0; i < buffer.length; i += 1) {
    samples[i] = decodeAlawSample(buffer[i]);
  }
  return samples;
}

/** Reads 16-bit little-endian PCM into samples, ignoring a trailing odd byte. */
export function bufferToPcm16(buffer: Buffer): Int16Array {
  const usable = buffer.length - (buffer.length % 2);
  const samples = new Int16Array(usable / 2);
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = buffer.readInt16LE(i * 2);
  }
  return samples;
}

/** Writes samples as 16-bit little-endian PCM. */
export function pcm16ToBuffer(samples: Int16Array): Buffer {
  const buffer = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    buffer.writeInt16LE(samples[i], i * 2);
  }
  return buffer;
}

/**
 * Doubles the sample rate by linear interpolation.
 *
 * `out[2i]` is the original sample; `out[2i+1]` is the midpoint to the next,
 * which is the exact reconstruction of a band-limited signal at twice the rate.
 */
export function upsample2x(samples: Int16Array): Int16Array {
  if (samples.length === 0) {
    return samples;
  }

  const out = new Int16Array(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    out[2 * i] = samples[i];
    const next = i + 1 < samples.length ? samples[i + 1] : samples[i];
    out[2 * i + 1] = Math.round((samples[i] + next) / 2);
  }
  return out;
}

/**
 * Normalizes one Telnyx media payload to canonical 16-bit PCM at 16 kHz.
 *
 * `encoding` is the `media_format.encoding` from the stream's `start` frame and
 * `sampleRate` its `sample_rate`. An empty buffer is returned for an encoding the
 * decoder does not understand, which the silence gate treats as silence (RF-7)
 * rather than scoring compressed bytes as audio.
 */
export function decodeMediaFrame(
  encoding: string,
  sampleRate: number,
  payload: Buffer,
): Buffer {
  if (payload.length === 0) {
    return Buffer.alloc(0);
  }

  switch ((encoding ?? '').toUpperCase()) {
    case 'PCMU':
      return pcm16ToBuffer(upsample2x(mulawToPcm16(payload)));
    case 'PCMA':
      return pcm16ToBuffer(upsample2x(alawToPcm16(payload)));
    case 'L16':
      // Already 16-bit linear PCM. Only re-rate when it arrives at 8 kHz.
      return sampleRate === 8000 ? pcm16ToBuffer(upsample2x(bufferToPcm16(payload))) : payload;
    default:
      return Buffer.alloc(0);
  }
}
