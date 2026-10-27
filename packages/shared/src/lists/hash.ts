/**
 * Spec 015 RF-24: the keyed, non-reversible membership hash.
 *
 * The same inputs must produce the same hash on the API (Node) and on the device
 * (Hermes), so this module implements SHA-256, HMAC and HKDF in plain TypeScript
 * with no `node:crypto` and no dependency (AGENTS.md §2.7, §12).
 *
 * The hash is deterministic per user, not salted per row: the backend must be able
 * to look up a single value for a number it already received. Non-reversibility
 * comes from the key, never from the hash being slow.
 */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_IV = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
  0x1f83d9ab, 0x5be0cd19,
]);

const BLOCK_SIZE = 64;
const HASH_SIZE = 32;

const PERSONAL_LIST_KEY_SALT = 'moshimoshi:personal-list:v1';
const HASH_DOMAIN = 'moshimoshi:list-member:v1:';
const KEY_PATTERN = /^[0-9a-f]{64}$/i;

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/** Encodes a string as UTF-8 without relying on `TextEncoder` (absent on Hermes). */
export function utf8ToBytes(value: string): Uint8Array {
  const bytes: number[] = [];
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x80) {
      bytes.push(codePoint);
    } else if (codePoint < 0x800) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint < 0x10000) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

/** Lowercase hex encoding, the format stored in `ListMembership.number_hash`. */
export function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

function hexToBytes(value: string): Uint8Array {
  if (value.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(value)) {
    throw new Error('Key must be an even-length hexadecimal string.');
  }
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

/** SHA-256 (FIPS 180-4). */
export function sha256(message: Uint8Array): Uint8Array {
  const bitLength = message.length * 8;
  const paddedLength =
    Math.ceil((message.length + 9) / BLOCK_SIZE) * BLOCK_SIZE;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[message.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  const state = new Uint32Array(SHA256_IV);
  const words = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += BLOCK_SIZE) {
    for (let index = 0; index < 16; index += 1) {
      words[index] = view.getUint32(offset + index * 4);
    }
    for (let index = 16; index < 64; index += 1) {
      const previous = words[index - 15];
      const recent = words[index - 2];
      const s0 = rotr(previous, 7) ^ rotr(previous, 18) ^ (previous >>> 3);
      const s1 = rotr(recent, 17) ^ rotr(recent, 19) ^ (recent >>> 10);
      words[index] =
        (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = state;

    for (let index = 0; index < 64; index += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + choice + SHA256_K[index] + words[index]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + majority) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    state[0] = (state[0] + a) >>> 0;
    state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0;
    state[3] = (state[3] + d) >>> 0;
    state[4] = (state[4] + e) >>> 0;
    state[5] = (state[5] + f) >>> 0;
    state[6] = (state[6] + g) >>> 0;
    state[7] = (state[7] + h) >>> 0;
  }

  const digest = new Uint8Array(HASH_SIZE);
  const digestView = new DataView(digest.buffer);
  for (let index = 0; index < state.length; index += 1) {
    digestView.setUint32(index * 4, state[index]);
  }
  return digest;
}

/** HMAC-SHA256 (RFC 2104), including keys longer than one block. */
export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  const normalizedKey = key.length > BLOCK_SIZE ? sha256(key) : key;
  const innerPad = new Uint8Array(BLOCK_SIZE);
  const outerPad = new Uint8Array(BLOCK_SIZE);
  for (let index = 0; index < BLOCK_SIZE; index += 1) {
    const byte = normalizedKey[index] ?? 0;
    innerPad[index] = byte ^ 0x36;
    outerPad[index] = byte ^ 0x5c;
  }

  const innerInput = new Uint8Array(BLOCK_SIZE + message.length);
  innerInput.set(innerPad);
  innerInput.set(message, BLOCK_SIZE);
  const innerDigest = sha256(innerInput);

  const outerInput = new Uint8Array(BLOCK_SIZE + HASH_SIZE);
  outerInput.set(outerPad);
  outerInput.set(innerDigest, BLOCK_SIZE);
  return sha256(outerInput);
}

/** HKDF-SHA256 (RFC 5869). Used once to derive each user's list key. */
export function hkdfSha256(
  inputKeyMaterial: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length: number,
): Uint8Array {
  if (length <= 0 || length > 255 * HASH_SIZE) {
    throw new Error(`HKDF length must be between 1 and ${255 * HASH_SIZE}.`);
  }

  const effectiveSalt = salt.length > 0 ? salt : new Uint8Array(HASH_SIZE);
  const pseudoRandomKey = hmacSha256(effectiveSalt, inputKeyMaterial);

  const output = new Uint8Array(length);
  let previous: Uint8Array = new Uint8Array(0);
  let offset = 0;
  for (let counter = 1; offset < length; counter += 1) {
    const blockInput = new Uint8Array(
      previous.length + info.length + 1,
    );
    blockInput.set(previous);
    blockInput.set(info, previous.length);
    blockInput[blockInput.length - 1] = counter;
    previous = hmacSha256(pseudoRandomKey, blockInput);
    const take = Math.min(previous.length, length - offset);
    output.set(previous.subarray(0, take), offset);
    offset += take;
  }
  return output;
}

/**
 * Derives the per-user list key from the backend master secret.
 *
 * The key is returned as 64 lowercase hex characters and handed to the device over
 * its authenticated channel; the master secret itself never leaves the backend.
 */
export function derivePersonalListKey(
  masterSecret: string,
  userId: number,
): string {
  if (masterSecret.length === 0) {
    throw new Error('A master secret is required to derive the list key.');
  }
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new Error('A positive integer user id is required to derive the list key.');
  }

  const key = hkdfSha256(
    utf8ToBytes(masterSecret),
    utf8ToBytes(PERSONAL_LIST_KEY_SALT),
    utf8ToBytes(`user:${userId}`),
    HASH_SIZE,
  );
  return bytesToHex(key);
}

/**
 * Hashes one listed number with its owner's key.
 *
 * The result is the only representation of the entry that may leave the device or
 * be stored server-side (Spec 015 RF-11, RF-24).
 */
export function hashListedNumber(keyHex: string, e164: string): string {
  if (!KEY_PATTERN.test(keyHex)) {
    throw new Error('The list key must be 64 hexadecimal characters.');
  }
  if (!/^\+\d{1,15}$/.test(e164)) {
    throw new Error('Only a strict E.164 number can be hashed.');
  }

  return bytesToHex(
    hmacSha256(hexToBytes(keyHex), utf8ToBytes(`${HASH_DOMAIN}${e164}`)),
  );
}
