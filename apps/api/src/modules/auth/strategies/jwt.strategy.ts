import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';

/** Distinguishes an access token from a refresh token in the signed payload. */
export const ACCESS_TOKEN_TYPE = 'access';

/**
 * RF-1 edge case: a 30-second leeway absorbs clock drift between the signing
 * host and the verifying host without meaningfully extending the 15-minute
 * access-token lifetime.
 */
export const JWT_CLOCK_TOLERANCE_SECONDS = 30;

/**
 * Decoded access-token claims. `tokenType` is what stops a refresh token from
 * being replayed as a bearer token, since both are signed with the same key.
 */
export interface AccessTokenPayload {
  sub: number;
  email?: string;
  tokenType?: string;
}

/** Shape attached to `request.user` after the guard admits a request (RF-3). */
export interface AuthenticatedUser {
  user_id: number;
  email?: string;
}

/**
 * Stateless access-token verification (Spec 002 RF-3, RF-4, RF-19).
 *
 * Verification is entirely cryptographic: the signature and `exp` claim are
 * checked against the configured secret and the result is the request user. No
 * database read happens here or anywhere downstream of this strategy, which is
 * what lets protected endpoints authenticate in constant time (RF-19).
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(configService: ConfigService) {
    const secret = configService.get<string>('JWT_SECRET');
    if (!secret) {
      // Same fail-loud policy as AuthService.issueSessionTokens: an empty secret
      // would verify tokens anyone could forge, so it must never be accepted.
      throw new Error('JWT_SECRET is not configured');
    }

    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: secret,
      algorithms: ['HS256'],
      jsonWebTokenOptions: { clockTolerance: JWT_CLOCK_TOLERANCE_SECONDS },
    });
  }

  /**
   * RF-4: any defect other than a bad signature or a stale `exp` reaches here as
   * an `UnauthorizedException` with no detail. A refresh token carries
   * `tokenType: 'refresh'` and is refused even though its signature is valid.
   */
  validate(payload: AccessTokenPayload): AuthenticatedUser {
    if (!payload || payload.tokenType !== ACCESS_TOKEN_TYPE) {
      throw new UnauthorizedException();
    }

    return { user_id: payload.sub, email: payload.email };
  }
}
