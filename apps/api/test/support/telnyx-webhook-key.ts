import { generateKeyPairSync, sign } from 'crypto';

/**
 * Spec 004 RF-16 e2e support.
 *
 * The webhook guard verifies a real Ed25519 signature against the public key in
 * the environment, so the integration suite needs a key pair it can both install
 * and sign with. This module generates one at import time, writes the raw public
 * half into `TELNYX_PUBLIC_KEY` *before* `AppModule`/`ConfigModule` are
 * evaluated, and exports the signing helper. It must be imported before
 * `test-env` and `AppModule`.
 */
const { publicKey, privateKey } = generateKeyPairSync('ed25519');

const spki = publicKey.export({ format: 'der', type: 'spki' });
/** The trailing 32 bytes of the SPKI DER are the raw Ed25519 public key. */
const rawPublicKey = spki.subarray(spki.length - 32).toString('base64');

process.env.TELNYX_PUBLIC_KEY = rawPublicKey;

export const TELNYX_TEST_PUBLIC_KEY = rawPublicKey;

/**
 * Signs exactly what the guard verifies: `${timestamp}|${rawBodyUtf8}`. The
 * caller must send the same body string to supertest so the bytes match.
 */
export function signTelnyxWebhook(rawBody: string, timestamp: string): string {
  const payload = Buffer.from(`${timestamp}|${rawBody}`);
  return sign(null, payload, privateKey).toString('base64');
}
