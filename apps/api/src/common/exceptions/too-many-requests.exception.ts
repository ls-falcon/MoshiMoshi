import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * HTTP 429 with a client-safe Spanish message.
 *
 * NestJS 10 ships no 429 exception class, and RF-14 needs the rate limit to be
 * distinguishable from an ordinary bad request by both the client and any future
 * guard, so it gets its own type rather than a bare `HttpException`.
 */
export class TooManyRequestsException extends HttpException {
  constructor(message = 'Demasiadas solicitudes. Inténtalo de nuevo más tarde.') {
    super(message, HttpStatus.TOO_MANY_REQUESTS);
  }
}
