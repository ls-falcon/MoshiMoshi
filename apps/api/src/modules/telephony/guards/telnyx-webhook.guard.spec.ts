import { generateKeyPairSync, sign, type KeyObject } from 'crypto';
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  INVALID_TELNYX_SIGNATURE_MESSAGE,
  TELNYX_PUBLIC_KEY_ENV,
  TELNYX_SIGNATURE_HEADER,
  TELNYX_TIMESTAMP_HEADER,
  TelnyxWebhookGuard,
  verifyTelnyxSignature,
} from './telnyx-webhook.guard';

function makeKeyPair(): { publicKeyBase64: string; privateKey: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  // The last 32 bytes of the SPKI DER are the raw public key Telnyx publishes.
  const raw = spki.subarray(spki.length - 32);
  return { publicKeyBase64: raw.toString('base64'), privateKey };
}

function signPayload(privateKey: KeyObject, timestamp: string, body: Buffer): string {
  const payload = Buffer.from(`${timestamp}|${body.toString('utf8')}`);
  return sign(null, payload, privateKey).toString('base64');
}

function makeContext(
  headers: Record<string, string>,
  rawBody?: Buffer,
): ExecutionContext {
  const request = { headers, rawBody };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('verifyTelnyxSignature (Spec 004 RF-16)', () => {
  const timestamp = '1759400000';
  const body = Buffer.from(JSON.stringify({ data: { event_type: 'call.initiated' } }));
  let publicKeyBase64: string;
  let privateKey: KeyObject;

  beforeEach(() => {
    ({ publicKeyBase64, privateKey } = makeKeyPair());
  });

  it('accepts a signature produced by the matching private key', () => {
    expect(
      verifyTelnyxSignature({
        publicKeyBase64,
        signatureBase64: signPayload(privateKey, timestamp, body),
        timestamp,
        rawBody: body,
        now: Number(timestamp),
      }),
    ).toBe(true);
  });

  it('rejects a body that was altered after signing', () => {
    const signature = signPayload(privateKey, timestamp, body);
    const tampered = Buffer.from(`${body.toString('utf8')}x`);

    expect(
      verifyTelnyxSignature({
        publicKeyBase64,
        signatureBase64: signature,
        timestamp,
        rawBody: tampered,
        now: Number(timestamp),
      }),
    ).toBe(false);
  });

  it('rejects a signature from a different key', () => {
    const attacker = makeKeyPair();

    expect(
      verifyTelnyxSignature({
        publicKeyBase64: attacker.publicKeyBase64,
        signatureBase64: signPayload(privateKey, timestamp, body),
        timestamp,
        rawBody: body,
        now: Number(timestamp),
      }),
    ).toBe(false);
  });

  it('rejects a replayed signature whose timestamp is stale', () => {
    expect(
      verifyTelnyxSignature({
        publicKeyBase64,
        signatureBase64: signPayload(privateKey, timestamp, body),
        timestamp,
        rawBody: body,
        now: Number(timestamp) + 3600,
      }),
    ).toBe(false);
  });

  it('rejects a malformed public key instead of throwing', () => {
    expect(
      verifyTelnyxSignature({
        publicKeyBase64: Buffer.from('short').toString('base64'),
        signatureBase64: signPayload(privateKey, timestamp, body),
        timestamp,
        rawBody: body,
        now: Number(timestamp),
      }),
    ).toBe(false);
  });
});

describe('TelnyxWebhookGuard (Spec 004 RF-16)', () => {
  // The guard uses the real clock, so the fixture timestamp must be fresh.
  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = Buffer.from(JSON.stringify({ data: { event_type: 'call.initiated' } }));
  let publicKeyBase64: string;
  let privateKey: KeyObject;
  let config: { get: jest.Mock };
  let guard: TelnyxWebhookGuard;

  function validHeaders(): Record<string, string> {
    return {
      [TELNYX_SIGNATURE_HEADER]: signPayload(privateKey, timestamp, body),
      [TELNYX_TIMESTAMP_HEADER]: timestamp,
    };
  }

  beforeEach(() => {
    ({ publicKeyBase64, privateKey } = makeKeyPair());
    config = { get: jest.fn().mockReturnValue(publicKeyBase64) };
    guard = new TelnyxWebhookGuard(config as unknown as ConfigService);
  });

  it('admits a webhook with a valid signature over the raw body', () => {
    expect(guard.canActivate(makeContext(validHeaders(), body))).toBe(true);
    expect(config.get).toHaveBeenCalledWith(TELNYX_PUBLIC_KEY_ENV);
  });

  it('rejects a forged signature with 401 (RF-16)', () => {
    const headers = validHeaders();
    headers[TELNYX_SIGNATURE_HEADER] = Buffer.alloc(64, 7).toString('base64');

    expect(() => guard.canActivate(makeContext(headers, body))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects a tampered body with 401 (RF-16)', () => {
    const tampered = Buffer.from('{"data":{"event_type":"call.hangup"}}');

    expect(() => guard.canActivate(makeContext(validHeaders(), tampered))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects a request with no signature header', () => {
    const headers = validHeaders();
    delete headers[TELNYX_SIGNATURE_HEADER];

    expect(() => guard.canActivate(makeContext(headers, body))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects a request where the raw body is unavailable', () => {
    expect(() => guard.canActivate(makeContext(validHeaders(), undefined))).toThrow(
      UnauthorizedException,
    );
  });

  it('fails closed when the public key is not configured', () => {
    config.get.mockReturnValue(undefined);

    expect(() => guard.canActivate(makeContext(validHeaders(), body))).toThrow(
      UnauthorizedException,
    );
  });

  it('never leaks why the signature was refused (RF-16)', () => {
    const headers = validHeaders();
    headers[TELNYX_SIGNATURE_HEADER] = 'not-a-signature';

    try {
      guard.canActivate(makeContext(headers, body));
      throw new Error('guard unexpectedly admitted the request');
    } catch (error) {
      expect((error as Error).message).toBe(INVALID_TELNYX_SIGNATURE_MESSAGE);
    }
  });
});
