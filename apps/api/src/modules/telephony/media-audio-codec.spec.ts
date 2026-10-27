import {
  CANONICAL_SAMPLE_RATE,
  alawToPcm16,
  bufferToPcm16,
  decodeMediaFrame,
  mulawToPcm16,
  pcm16ToBuffer,
  upsample2x,
} from './media-audio-codec';

describe('media-audio-codec', () => {
  describe('mulawToPcm16 (G.711 mu-law)', () => {
    it('decodes the extreme quantization codes symmetrically', () => {
      // 0x00 is the most negative code, 0x80 its positive mirror.
      expect(mulawToPcm16(Buffer.from([0x00]))[0]).toBe(-32124);
      expect(mulawToPcm16(Buffer.from([0x80]))[0]).toBe(32124);
    });

    it('decodes both digital-silence codes to zero', () => {
      expect(mulawToPcm16(Buffer.from([0xff]))[0]).toBe(0);
      expect(mulawToPcm16(Buffer.from([0x7f]))[0]).toBe(0);
    });
  });

  describe('alawToPcm16 (G.711 A-law)', () => {
    it('decodes the two zero codes to their +/-8 quantization', () => {
      expect(alawToPcm16(Buffer.from([0x55]))[0]).toBe(-8);
      expect(alawToPcm16(Buffer.from([0xd5]))[0]).toBe(8);
    });
  });

  describe('upsample2x', () => {
    it('doubles the sample count, interpolating the midpoint', () => {
      const out = upsample2x(Int16Array.from([0, 100]));
      expect(Array.from(out)).toEqual([0, 50, 100, 100]);
    });

    it('is a no-op on an empty frame', () => {
      expect(upsample2x(new Int16Array(0)).length).toBe(0);
    });
  });

  describe('bufferToPcm16 / pcm16ToBuffer', () => {
    it('round-trips little-endian samples', () => {
      const samples = Int16Array.from([-32768, -1, 0, 1, 32767]);
      expect(Array.from(bufferToPcm16(pcm16ToBuffer(samples)))).toEqual(Array.from(samples));
    });

    it('ignores a trailing odd byte rather than throwing', () => {
      expect(bufferToPcm16(Buffer.from([0x01, 0x00, 0x7f])).length).toBe(1);
    });
  });

  describe('decodeMediaFrame', () => {
    it('decodes PCMU silence to canonical-rate zero PCM', () => {
      const decoded = decodeMediaFrame('PCMU', 8000, Buffer.from([0xff, 0xff]));
      // 2 mu-law bytes -> 2 samples -> 4 samples at 16 kHz -> 8 zero bytes.
      expect(decoded).toEqual(Buffer.alloc(8));
    });

    it('is case-insensitive about the encoding', () => {
      expect(decodeMediaFrame('pcma', 8000, Buffer.from([0xd5])).length).toBeGreaterThan(0);
    });

    it('passes 16 kHz L16 straight through', () => {
      const payload = pcm16ToBuffer(Int16Array.from([1, 2, 3]));
      expect(decodeMediaFrame('L16', 16000, payload)).toEqual(payload);
    });

    it('re-rates 8 kHz L16 by doubling the samples', () => {
      const payload = pcm16ToBuffer(Int16Array.from([0, 10]));
      expect(decodeMediaFrame('L16', 8000, payload).length).toBe(payload.length * 2);
    });

    it('returns an empty buffer for an unsupported codec', () => {
      expect(decodeMediaFrame('G722', 8000, Buffer.from([1, 2, 3])).length).toBe(0);
    });

    it('returns an empty buffer for an empty payload', () => {
      expect(decodeMediaFrame('PCMU', 8000, Buffer.alloc(0)).length).toBe(0);
    });
  });

  it('targets the DSP sample rate', () => {
    expect(CANONICAL_SAMPLE_RATE).toBe(16000);
  });
});
