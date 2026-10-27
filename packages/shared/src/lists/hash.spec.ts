import {
  bytesToHex,
  derivePersonalListKey,
  hashListedNumber,
  hkdfSha256,
  hmacSha256,
  sha256,
} from './hash';

function hexToBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function ascii(value: string): Uint8Array {
  return Uint8Array.from(value, (character) => character.charCodeAt(0));
}

describe('sha256', () => {
  it('hashes the empty string', () => {
    expect(bytesToHex(sha256(new Uint8Array(0)))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('hashes "abc"', () => {
    expect(bytesToHex(sha256(ascii('abc')))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('hashes the multi-block NIST message', () => {
    expect(
      bytesToHex(
        sha256(ascii('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')),
      ),
    ).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });
});

describe('hmacSha256 (RFC 4231)', () => {
  it('matches test case 1', () => {
    const key = new Uint8Array(20).fill(0x0b);
    expect(bytesToHex(hmacSha256(key, ascii('Hi There')))).toBe(
      'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
    );
  });

  it('matches test case 2', () => {
    expect(
      bytesToHex(hmacSha256(ascii('Jefe'), ascii('what do ya want for nothing?'))),
    ).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
  });

  it('matches test case 3', () => {
    expect(
      bytesToHex(hmacSha256(new Uint8Array(20).fill(0xaa), new Uint8Array(50).fill(0xdd))),
    ).toBe(
      '773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe',
    );
  });

  it('matches test case 4', () => {
    const key = Uint8Array.from({ length: 25 }, (_, index) => index + 1);
    expect(
      bytesToHex(hmacSha256(key, new Uint8Array(50).fill(0xcd))),
    ).toBe(
      '82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b',
    );
  });

  it('hashes keys larger than one block', () => {
    expect(
      bytesToHex(
        hmacSha256(
          new Uint8Array(131).fill(0xaa),
          ascii('Test Using Larger Than Block-Size Key - Hash Key First'),
        ),
      ),
    ).toBe(
      '60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54',
    );
  });
});

describe('hkdfSha256 (RFC 5869 test case 1)', () => {
  it('expands to the published 42-byte output', () => {
    const ikm = new Uint8Array(22).fill(0x0b);
    const salt = hexToBytes('000102030405060708090a0b0c');
    const info = hexToBytes('f0f1f2f3f4f5f6f7f8f9');

    expect(bytesToHex(hkdfSha256(ikm, salt, info, 42))).toBe(
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf' +
        '34007208d5b887185865',
    );
  });

  it('rejects lengths outside the RFC limit', () => {
    expect(() => hkdfSha256(new Uint8Array(1), new Uint8Array(0), new Uint8Array(0), 0)).toThrow();
    expect(() =>
      hkdfSha256(new Uint8Array(1), new Uint8Array(0), new Uint8Array(0), 255 * 32 + 1),
    ).toThrow();
  });
});

describe('derivePersonalListKey', () => {
  it('is deterministic and returns 64 lowercase hex characters', () => {
    const key = derivePersonalListKey('master-secret', 42);

    expect(key).toBe(derivePersonalListKey('master-secret', 42));
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('separates users and secrets', () => {
    const first = derivePersonalListKey('master-secret', 1);
    const secondUser = derivePersonalListKey('master-secret', 2);
    const secondSecret = derivePersonalListKey('other-secret', 1);

    expect(first).not.toBe(secondUser);
    expect(first).not.toBe(secondSecret);
  });

  it('rejects an empty secret or a non-positive user id', () => {
    expect(() => derivePersonalListKey('', 1)).toThrow();
    expect(() => derivePersonalListKey('master-secret', 0)).toThrow();
    expect(() => derivePersonalListKey('master-secret', 1.5)).toThrow();
  });
});

describe('hashListedNumber', () => {
  const key = derivePersonalListKey('master-secret', 7);

  it('is deterministic and non-reversible in shape', () => {
    const hash = hashListedNumber(key, '+51999999999');

    expect(hash).toBe(hashListedNumber(key, '+51999999999'));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain('51999999999');
  });

  it('depends on the key and on the number', () => {
    const otherKey = derivePersonalListKey('master-secret', 8);

    expect(hashListedNumber(key, '+51999999999')).not.toBe(
      hashListedNumber(otherKey, '+51999999999'),
    );
    expect(hashListedNumber(key, '+51999999999')).not.toBe(
      hashListedNumber(key, '+51999999998'),
    );
  });

  it('rejects malformed keys and numbers', () => {
    expect(() => hashListedNumber('not-a-key', '+51999999999')).toThrow();
    expect(() => hashListedNumber(key, '51999999999')).toThrow();
    expect(() => hashListedNumber(key, '+51 999 999 999')).toThrow();
  });
});
