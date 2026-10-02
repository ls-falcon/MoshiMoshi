import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'crypto';

import { ACCESS_TOKEN_TYPE } from '../strategies/jwt.strategy';
import type { TokenSubject } from './auth.service';
import { PrismaService } from '../../../prisma/prisma.service';

/** 256 bits of entropy, rendered as 64 hexadecimal characters. */
export const REFRESH_TOKEN_BYTES = 32;
export const REFRESH_TOKEN_HEX_LENGTH = REFRESH_TOKEN_BYTES * 2;

/** Spec 002 RF-1 lifetimes, mirrored from AuthService. */
export const DEFAULT_ACCESS_TTL = '900s';
export const DEFAULT_REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Why a session was created or renewed (Spec 002 RF-14). `verification` is the
 * first issuance after phone verification (Spec 001 RF-11), `sign_in` is a
 * password login, and `refresh` is a rotation.
 */
export type SessionIssuanceType = 'verification' | 'sign_in' | 'refresh';

/**
 * The subset of Prisma needed to persist a refresh session. Accepting this
 * instead of the full `PrismaService` lets rotation run the revoke and the
 * create in one transaction (Spec 002 RF-5/RF-6) by passing the transaction
 * client, without giving this service knowledge of any other table.
 */
type RefreshTokenStore = Pick<PrismaService, 'refreshToken'>;

/** Unit → milliseconds, for the `JWT_REFRESH_TTL` config string. */
const DURATION_UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/**
 * Converts a signed-JWT lifetime string (`900s`, `15m`, `7d`, `604800s`) into
 * milliseconds for the refresh-token `expires_at` column. A bare number is read
 * as seconds. An unparseable value falls back rather than producing `NaN`, which
 * would write an unusable `Invalid Date`.
 */
export function parseDurationToMs(value: string | undefined, fallbackMs: number): number {
  if (!value) {
    return fallbackMs;
  }

  const match = /^(\d+)\s*(ms|s|m|h|d)?$/.exec(value.trim());
  if (!match) {
    return fallbackMs;
  }

  const amount = Number(match[1]);
  const multiplier = DURATION_UNIT_MS[match[2] ?? 's'];
  return Number.isFinite(amount) ? amount * multiplier : fallbackMs;
}

/**
 * Owns the opaque refresh token of Spec 002 RF-1 and RF-2 (and the access-token
 * signing that shares its secret).
 *
 * A refresh token is 256 random bits, never a JWT: it carries no claims, so it
 * cannot be trusted for anything except the hash lookup that redeems it. Only
 * the SHA-256 hash is persisted, which means a database disclosure yields
 * material that cannot be replayed against the API (RF-2).
 */
@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Creates the token/hash/expiry triple without touching the database. Kept
   * separate from `createRefreshToken` so callers that only need to derive or
   * inspect a token (rotation, tests) do not trigger persistence.
   */
  generateRefreshToken(): { token: string; tokenHash: string; expiresAt: Date } {
    const token = randomBytes(REFRESH_TOKEN_BYTES).toString('hex');
    const tokenHash = this.hashRefreshToken(token);
    const expiresAt = new Date(
      Date.now() +
        parseDurationToMs(
          this.configService.get<string>('JWT_REFRESH_TTL'),
          DEFAULT_REFRESH_TTL_MS,
        ),
    );

    return { token, tokenHash, expiresAt };
  }

  /** SHA-256 in hexadecimal; deterministic so a presented token is looked up by hash. */
  hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /**
   * Persists a new refresh session (RF-2, RF-14) and returns the raw token to be
   * delivered once to the client. The raw token never reaches the database or
   * the log; the caller is the only party that ever sees it.
   */
  async createRefreshToken(
    userId: number,
    issuanceType: SessionIssuanceType,
    store: RefreshTokenStore = this.prisma,
  ): Promise<{ token: string; expiresAt: Date }> {
    const { token, tokenHash, expiresAt } = this.generateRefreshToken();

    const row = await store.refreshToken.create({
      data: {
        user_id: userId,
        token_hash: tokenHash,
        expires_at: expiresAt,
      },
    });

    this.logIssuance(userId, issuanceType, row.token_id);

    return { token, expiresAt };
  }

  /**
   * Signs a 15-minute access token (RF-1). Fails loudly when the secret is
   * absent, matching `AuthService.issueSessionTokens`, instead of signing with an
   * empty key that anyone could forge.
   */
  issueAccessToken(subject: TokenSubject): string {
    const secret = this.configService.get<string>('JWT_SECRET');
    if (!secret) {
      throw new InternalServerErrorException('JWT_SECRET is not configured');
    }

    return this.jwtService.sign(
      { sub: subject.user_id, email: subject.email, tokenType: ACCESS_TOKEN_TYPE },
      { secret, expiresIn: this.accessTtl },
    );
  }

  private get accessTtl(): string {
    return this.configService.get<string>('JWT_ACCESS_TTL') || DEFAULT_ACCESS_TTL;
  }

  /**
   * RF-14 records the account identifier, the timestamp, and the issuance type.
   * The persisted row id stands in for the token so the log correlates to the
   * session without ever containing replayable material (RF-20).
   */
  private logIssuance(userId: number, issuanceType: SessionIssuanceType, tokenId: number): void {
    this.logger.log(
      `Session refresh token issued. userId=${userId} issuanceType=${issuanceType} tokenId=${tokenId} issuedAt=${new Date().toISOString()}`,
    );
  }
}
