import { createPublicKey, verify as verifySignature } from 'crypto';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * Spec 004 RF-16. Telnyx signs every webhook with an Ed25519 key and publishes
 * the public half; the signature is base64 over the string
 * `${telnyx-timestamp}|${rawBody}` and arrives in `telnyx-signature-ed25519`.
 *
 * The key is read from the environment only (AGENTS.md 2.4): it is never
 * hardcoded, never returned, and the guard fails closed (rejects everything)
 * when it is absent, so a misconfigured deployment blocks traffic instead of
 * silently trusting forged webhooks.
 */
export const TELNYX_PUBLIC_KEY_ENV = 'TELNYX_PUBLIC_KEY';
export const TELNYX_SIGNATURE_HEADER = 'telnyx-signature-ed25519';
export const TELNYX_TIMESTAMP_HEADER = 'telnyx-timestamp';

/**
 * A signed webhook whose timestamp is older than this is refused, which is what
 * stops a previously captured, validly signed request from being replayed.
 * Telnyx's own guidance is a five-minute window.
 */
export const TELNYX_WEBHOOK_TOLERANCE_SECONDS = 300;

/** One generic message for every rejection, so nothing about the failure leaks. */
export const INVALID_TELNYX_SIGNATURE_MESSAGE = 'Firma de webhook no válida.';

/**
 * Raw Ed25519 keys are 32 bytes; Node's `createPublicKey` wants a full DER
 * SubjectPublicKeyInfo. This is the fixed 12-byte SPKI header for Ed25519, which
 * turns a raw key into one without shelling out to OpenSSL.
 */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export interface TelnyxSignatureInput {
  publicKeyBase64: string;
  signatureBase64: string;
  timestamp: string;
  rawBody: Buffer;
  /** Injectable clock (unix seconds) so freshness is deterministic in tests. */
  now?: number;
  toleranceSeconds?: number;
}

/**
 * Pure verification helper: no request, no config, no throw. The guard wraps it
 * so the cryptographic core is testable with a generated key pair.
 */
export function verifyTelnyxSignature(input: TelnyxSignatureInput): boolean {
  const nowSeconds = input.now ?? Math.floor(Date.now() / 1000);
  const tolerance = input.toleranceSeconds ?? TELNYX_WEBHOOK_TOLERANCE_SECONDS;

  const timestampSeconds = Number.parseInt(input.timestamp, 10);
  if (!Number.isFinite(timestampSeconds)) {
    return false;
  }
  if (Math.abs(nowSeconds - timestampSeconds) > tolerance) {
    return false;
  }

  try {
    const rawPublicKey = Buffer.from(input.publicKeyBase64, 'base64');
    if (rawPublicKey.length !== 32) {
      return false;
    }

    const publicKey = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, rawPublicKey]),
      format: 'der',
      type: 'spki',
    });

    const signature = Buffer.from(input.signatureBase64, 'base64');
    if (signature.length !== 64) {
      return false;
    }

    const signedPayload = Buffer.from(`${input.timestamp}|${input.rawBody.toString('utf8')}`);
    return verifySignature(null, signedPayload, publicKey, signature);
  } catch {
    // A malformed key or signature is a rejection, never a 500.
    return false;
  }
}

export interface RawBodyRequest {
  rawBody?: Buffer;
  headers: Record<string, string | string[] | undefined>;
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

@Injectable()
export class TelnyxWebhookGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RawBodyRequest>();
    const rawBody = request.rawBody;
    const signature = firstHeaderValue(request.headers[TELNYX_SIGNATURE_HEADER]);
    const timestamp = firstHeaderValue(request.headers[TELNYX_TIMESTAMP_HEADER]);
    const publicKey = this.configService.get<string>(TELNYX_PUBLIC_KEY_ENV);

    if (!rawBody || !signature || !timestamp || !publicKey) {
      throw new UnauthorizedException(INVALID_TELNYX_SIGNATURE_MESSAGE);
    }

    const valid = verifyTelnyxSignature({
      publicKeyBase64: publicKey,
      signatureBase64: signature,
      timestamp,
      rawBody,
    });

    if (!valid) {
      throw new UnauthorizedException(INVALID_TELNYX_SIGNATURE_MESSAGE);
    }

    return true;
  }
}
