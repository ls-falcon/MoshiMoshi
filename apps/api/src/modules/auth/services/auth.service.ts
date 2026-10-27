import {
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { ApiResponse } from '@moshimoshi/shared';

import { AccountLockoutService, lockoutMessage } from './account-lockout.service';
import { PasswordHasherService } from './password-hasher.service';
import { TokenService } from './token.service';
import { RefreshTokenDto } from '../dto/refresh-token.dto';
import { SignInDto } from '../dto/sign-in.dto';
import { TooManyRequestsException } from '../../../common/exceptions/too-many-requests.exception';
import { PrismaService } from '../../../prisma/prisma.service';

/** Default lifetimes from Spec 002 RF-1: 15 minutes and 7 days. */
const DEFAULT_ACCESS_TTL = '900s';
const DEFAULT_REFRESH_TTL = '604800s';

/**
 * One message for every credential failure. A distinct "no such account" reply
 * would confirm which email addresses are registered (RF-16).
 */
const INVALID_CREDENTIALS_MESSAGE = 'Las credenciales son incorrectas.';

/** Specified verbatim for RF-16, and deliberately different from the 401 above. */
const UNVERIFIED_MESSAGE = 'La verificación de número telefónico está incompleta';

/**
 * `is_active` is the administrative kill switch, a different axis from
 * `is_verified`: a suspended account has a valid password and a verified phone,
 * so neither RF-16 check rejects it.
 *
 * Reported only after the password has matched, so it discloses nothing to a
 * caller who cannot already authenticate.
 */
const INACTIVE_MESSAGE = 'Tu cuenta está desactivada. Contacta con soporte para reactivarla.';

/**
 * A real Argon2id hash over a throwaway string, compared against when no account
 * matches. Argon2id is intentionally slow, so returning early for an unknown
 * email would make that path measurably faster than a wrong password and leak
 * account existence through response time. This is a constant, not a secret, and
 * it can never authenticate anyone.
 */
const TIMING_EQUALIZER_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$PCqethyfqROQef73j7qrPg$iWdd5gmQ2kYMshFuP3pvjh9cp8o0VogqrWj40GeFw+I';

/**
 * One message for every refresh rejection (RF-4, RF-7). An unknown token, an
 * expired one, and a replayed one are indistinguishable to the caller, so an
 * attacker cannot tell a guess from a token that was actually revoked.
 */
const INVALID_REFRESH_TOKEN_MESSAGE = 'El token de actualización es inválido o expiró.';

const SIGN_IN_SUCCESS_MESSAGE = 'Inicio de sesión exitoso.';
const REFRESH_SUCCESS_MESSAGE = 'Sesión renovada correctamente.';
const SIGN_OUT_SUCCESS_MESSAGE = 'Sesión cerrada correctamente.';

export interface SessionTokens {
  /**
   * The account the session belongs to. Returned alongside the tokens so the
   * client can key per-user local state (e.g. its cached profile) without
   * decoding the access token.
   */
  userId: number;
  accessToken: string;
  refreshToken: string;
}

export interface TokenSubject {
  user_id: number;
  email: string;
}

/**
 * Issues the initial session pair returned when a phone number is first verified.
 *
 * Scope note: Spec 002 RF-2 through RF-7 own refresh-token rotation, hash
 * storage, replay detection, and revocation. Those tables and that rotation loop
 * are deliberately not implemented here, so the refresh token issued below is
 * not yet persisted and cannot be redeemed. Only the first issuance is in scope
 * for Spec 001 RF-11.
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
    private readonly passwordHasher: PasswordHasherService,
    private readonly tokenService: TokenService,
    private readonly accountLockout: AccountLockoutService,
  ) {}

  /**
   * Sign-in credential check (RF-16).
   *
   * The password is verified *before* the verification state is inspected. That
   * ordering is the requirement, not an implementation detail: rejecting an
   * unverified account with 403 first would answer for an attacker probing which
   * email addresses are registered, and would reject the right password for a
   * wrong reason.
   *
   * Returns the account subject on success. Token issuance for sign-in belongs
   * to Spec 002, so nothing is signed here.
   *
   * @throws UnauthorizedException 401 when the email is unknown or the password
   *   is wrong, with an identical message either way.
   * @throws ForbiddenException 403 when the credentials are valid but the phone
   *   number has not been verified, or the account has been deactivated.
   */
  async validateCredentials(email: string, password: string): Promise<TokenSubject> {
    const user = await this.prisma.user.findFirst({ where: { email } });

    const passwordMatches = await this.passwordHasher.verifyPassword(
      password,
      user?.password_hash ?? TIMING_EQUALIZER_HASH,
    );

    if (!user || !passwordMatches) {
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }

    if (!user.is_verified) {
      throw new ForbiddenException(UNVERIFIED_MESSAGE);
    }

    // Checked after the password for the same reason as above: an earlier check
    // would confirm to an unauthenticated caller that an email is registered.
    // The unverified message wins when both apply, because finishing
    // verification is the action that would actually unblock the user.
    if (!user.is_active) {
      throw new ForbiddenException(INACTIVE_MESSAGE);
    }

    return { user_id: user.user_id, email: user.email };
  }

  async issueSessionTokens(user: TokenSubject): Promise<SessionTokens> {
    const secret = this.configService.get<string>('JWT_SECRET');
    if (!secret) {
      // Never sign with an implicit or empty secret: an unset variable would
      // otherwise produce tokens any party could forge.
      throw new InternalServerErrorException('JWT_SECRET is not configured');
    }

    const accessToken = this.jwtService.sign(
      { sub: user.user_id, email: user.email, tokenType: 'access' },
      { secret, expiresIn: this.accessTtl },
    );

    const refreshToken = this.jwtService.sign(
      { sub: user.user_id, email: user.email, tokenType: 'refresh' },
      { secret, expiresIn: this.refreshTtl },
    );

    return { userId: user.user_id, accessToken, refreshToken };
  }

  /**
   * Full sign-in (Spec 002 RF-1, RF-8, RF-9, RF-10, RF-13, RF-14).
   *
   * The lock gate runs before the password comparison, so a locked account is
   * refused without spending Argon2id work and without hinting whether the
   * password was right (RF-12 edge case). Verification state is inspected only
   * after the password has matched, so neither the 403 nor the 401 can be used
   * to probe which emails are registered (RF-8, RF-9).
   *
   * @throws TooManyRequestsException 429 while the account is locked.
   * @throws UnauthorizedException 401 for an unknown email or a wrong password.
   * @throws ForbiddenException 403 when the phone is unverified or the account
   *   has been deactivated.
   */
  async signIn(dto: SignInDto): Promise<ApiResponse<SessionTokens>> {
    const user = await this.prisma.user.findFirst({ where: { email: dto.email } });

    if (user) {
      this.accountLockout.assertNotLocked(user);
    }

    const passwordMatches = await this.passwordHasher.verifyPassword(
      dto.password,
      user?.password_hash ?? TIMING_EQUALIZER_HASH,
    );

    if (!user || !passwordMatches) {
      if (user) {
        const failure = await this.accountLockout.registerFailedAttempt(user);
        // The failure that reaches the threshold leaves the account locked, so
        // the client is told the lock began (RF-12) rather than shown the
        // generic credential error and then surprised by a 429 on the retry.
        if (this.accountLockout.isLocked(failure)) {
          throw new TooManyRequestsException(
            lockoutMessage(this.accountLockout.remainingLockMs(failure)),
          );
        }
      }
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }

    // Same order as `validateCredentials`, and the unverified message wins when
    // an account is both unverified and deactivated: finishing verification is
    // the action that would actually unblock the user.
    if (!user.is_verified) {
      throw new ForbiddenException(UNVERIFIED_MESSAGE);
    }
    if (!user.is_active) {
      throw new ForbiddenException(INACTIVE_MESSAGE);
    }

    await this.accountLockout.resetFailedAttempts(user.user_id);

    const accessToken = this.tokenService.issueAccessToken({
      user_id: user.user_id,
      email: user.email,
    });
    const { token: refreshToken } = await this.tokenService.createRefreshToken(
      user.user_id,
      'sign_in',
    );

    return {
      statusCode: 200,
      data: { userId: user.user_id, accessToken, refreshToken },
      message: SIGN_IN_SUCCESS_MESSAGE,
    };
  }

  /**
   * Rotating session renewal (Spec 002 RF-5, RF-6, RF-7).
   *
   * The presented row is claimed with a conditional `updateMany` inside the
   * transaction: `revoked_at: null` makes the claim a compare-and-swap, so two
   * concurrent renewals of the same token cannot both succeed. The loser sees
   * `count === 0` and is treated exactly like a replay — every session for the
   * account is revoked (RF-7).
   *
   * @throws UnauthorizedException 401 for an unknown, expired, revoked, or
   *   concurrently-consumed token, all with one message.
   */
  async refreshSession(dto: RefreshTokenDto): Promise<ApiResponse<SessionTokens>> {
    const tokenHash = this.tokenService.hashRefreshToken(dto.refreshToken);
    const presented = await this.prisma.refreshToken.findFirst({
      where: { token_hash: tokenHash },
    });

    if (!presented) {
      throw new UnauthorizedException(INVALID_REFRESH_TOKEN_MESSAGE);
    }

    // RF-7: a revoked token being presented means it was captured and replayed,
    // so the whole account is signed out, not just the presented session.
    if (presented.revoked_at !== null) {
      await this.revokeAllRefreshTokens(presented.user_id);
      throw new UnauthorizedException(INVALID_REFRESH_TOKEN_MESSAGE);
    }

    if (presented.expires_at.getTime() <= Date.now()) {
      throw new UnauthorizedException(INVALID_REFRESH_TOKEN_MESSAGE);
    }

    const user = await this.prisma.user.findFirst({ where: { user_id: presented.user_id } });
    if (!user || !user.is_active) {
      // A deactivation revokes sessions through `UserService`; reaching here
      // means a token outlived the account state, so all sessions are cleared
      // rather than renewed (RF-10).
      await this.revokeAllRefreshTokens(presented.user_id);
      throw new UnauthorizedException(INVALID_REFRESH_TOKEN_MESSAGE);
    }

    const rotated = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.refreshToken.updateMany({
        where: { token_id: presented.token_id, revoked_at: null },
        data: { revoked_at: new Date() },
      });

      if (claimed.count !== 1) {
        return null;
      }

      return this.tokenService.createRefreshToken(presented.user_id, 'refresh', tx);
    });

    if (!rotated) {
      await this.revokeAllRefreshTokens(presented.user_id);
      throw new UnauthorizedException(INVALID_REFRESH_TOKEN_MESSAGE);
    }

    const accessToken = this.tokenService.issueAccessToken({
      user_id: user.user_id,
      email: user.email,
    });

    return {
      statusCode: 200,
      data: { userId: user.user_id, accessToken, refreshToken: rotated.token },
      message: REFRESH_SUCCESS_MESSAGE,
    };
  }

  /**
   * Sign-out (Spec 002 RF-11). Revokes the presented token and records the
   * timestamp.
   *
   * `updateMany` and not `update`: a sign-out is idempotent and must not reveal
   * whether the presented token existed, so the "not found" case is a no-op that
   * still returns success.
   */
  async signOut(dto: RefreshTokenDto): Promise<ApiResponse<null>> {
    const tokenHash = this.tokenService.hashRefreshToken(dto.refreshToken);

    await this.prisma.refreshToken.updateMany({
      where: { token_hash: tokenHash, revoked_at: null },
      data: { revoked_at: new Date() },
    });

    return { statusCode: 200, data: null, message: SIGN_OUT_SUCCESS_MESSAGE };
  }

  /** Revokes every still-active session an account owns (RF-7, RF-10). */
  private async revokeAllRefreshTokens(userId: number): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { user_id: userId, revoked_at: null },
      data: { revoked_at: new Date() },
    });
  }

  private get accessTtl(): string {
    return this.configService.get<string>('JWT_ACCESS_TTL') || DEFAULT_ACCESS_TTL;
  }

  private get refreshTtl(): string {
    return this.configService.get<string>('JWT_REFRESH_TTL') || DEFAULT_REFRESH_TTL;
  }
}
