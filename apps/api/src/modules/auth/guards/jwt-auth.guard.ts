import { ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

import type { AuthenticatedUser } from '../strategies/jwt.strategy';

/**
 * RF-4: one generic Spanish message for every rejection. Passport's default
 * handler echoes `info`, which leaks whether a token was expired, malformed, or
 * missing; discarding it keeps the response indistinguishable.
 */
export const JWT_AUTH_GUARD_MESSAGE = 'No autorizado.';

/**
 * Admits requests whose `Authorization: Bearer <access-token>` header verifies
 * (Spec 002 RF-3, RF-4, RF-19). Delegates entirely to the stateless
 * `JwtStrategy`; there is no database lookup on this path.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  handleRequest<TUser = AuthenticatedUser>(
    err: unknown,
    user: TUser | false,
    _info: unknown,
    _context: ExecutionContext,
  ): TUser {
    if (err || !user) {
      throw new UnauthorizedException(JWT_AUTH_GUARD_MESSAGE);
    }

    return user;
  }
}
