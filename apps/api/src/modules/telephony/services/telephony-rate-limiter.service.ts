import { Injectable } from '@nestjs/common';

import { TooManyRequestsException } from '../../../common/exceptions/too-many-requests.exception';

/** Spec 003 RF-6: at most 10 token requests in any rolling 5-minute window. */
export const TOKEN_REQUEST_LIMIT = 10;
export const TOKEN_REQUEST_WINDOW_MS = 5 * 60 * 1000;

/** Spanish, client-facing rejection (RF-6, RF-14). */
export const TOKEN_RATE_LIMIT_MESSAGE =
  'Has solicitado demasiados tokens de telefonía. Espera unos minutos antes de intentar de nuevo.';

/**
 * Sliding-window limiter for ephemeral token requests (Spec 003 RF-6).
 *
 * The window is derived from the request timestamps themselves rather than a
 * fixed bucket or a timer, so it is a true rolling 5 minutes: a burst that stops
 * is forgotten 5 minutes after each individual request, not at the next bucket
 * boundary. State is per process and in memory, which is the correct scope for
 * the MVP (AGENTS.md 11.9); it is a request throttle, not a state transition, so
 * it is not persisted.
 */
@Injectable()
export class TelephonyRateLimiterService {
  private readonly hitsByUser = new Map<number, number[]>();

  /**
   * Records one token request for the user and throws when the user has already
   * made {@link TOKEN_REQUEST_LIMIT} requests inside the window (RF-6).
   *
   * @throws TooManyRequestsException 429 with a Spanish message.
   */
  consume(userId: number): void {
    const now = Date.now();
    const windowStart = now - TOKEN_REQUEST_WINDOW_MS;

    const recent = (this.hitsByUser.get(userId) ?? []).filter(
      (timestamp) => timestamp > windowStart,
    );

    if (recent.length >= TOKEN_REQUEST_LIMIT) {
      this.hitsByUser.set(userId, recent);
      throw new TooManyRequestsException(TOKEN_RATE_LIMIT_MESSAGE);
    }

    recent.push(now);
    this.hitsByUser.set(userId, recent);
  }
}
