import { Injectable } from '@nestjs/common';

import { TooManyRequestsException } from '../../../common/exceptions/too-many-requests.exception';

/**
 * Registration throttle (added 2026-10-05 with the SMS verification removal).
 *
 * Verification used to make registration expensive on Telnyx's side, which
 * throttled abuse for free. Removing it removed that brake while *also* making
 * each successful registration permanently claim a Telnyx virtual number, so the
 * endpoint is now the cheapest possible way to drain the pool. This is the
 * replacement brake.
 *
 * Keyed by client IP rather than by email, because the point is to stop a script
 * registering many accounts; an email key would be trivially rotated.
 */
export const REGISTRATION_RATE_LIMIT = 5;
export const REGISTRATION_RATE_WINDOW_MS = 60 * 60 * 1000;

/** Spanish, client-facing (Constitution §8: user-facing copy is Spanish). */
export const REGISTRATION_RATE_LIMIT_MESSAGE =
  'Has registrado demasiadas cuentas. Espera una hora antes de intentar de nuevo.';

/** Injection token and port, so tests can supply a no-op. */
export const REGISTRATION_RATE_LIMITER = Symbol('REGISTRATION_RATE_LIMITER');
export interface RegistrationRateLimiterPort {
  consume(client: string): void;
}

/** Buckets older than the window are dropped so state cannot grow unbounded. */
export const MAX_TRACKED_CLIENTS = 10_000;

@Injectable()
export class RegistrationRateLimiterService implements RegistrationRateLimiterPort {
  private readonly hitsByClient = new Map<string, number[]>();

  /** Diagnostic for tests; the limiter holds timestamps only, never payloads. */
  get trackedClients(): number {
    return this.hitsByClient.size;
  }

  /**
   * Records one registration attempt, throwing once the client is over the limit.
   *
   * A true rolling window derived from the timestamps themselves, so a burst is
   * forgotten one window after each individual attempt rather than at the next
   * bucket boundary. State is per process and in memory, which is the right scope
   * for the MVP (AGENTS.md §11.9): this is a request throttle, not a state
   * transition, so nothing is persisted.
   *
   * @throws TooManyRequestsException 429 with a Spanish message.
   */
  consume(client: string): void {
    const now = Date.now();
    const windowStart = now - REGISTRATION_RATE_WINDOW_MS;

    const recent = (this.hitsByClient.get(client) ?? []).filter(
      (timestamp) => timestamp > windowStart,
    );

    if (recent.length >= REGISTRATION_RATE_LIMIT) {
      this.hitsByClient.set(client, recent);
      throw new TooManyRequestsException(REGISTRATION_RATE_LIMIT_MESSAGE);
    }

    recent.push(now);
    this.hitsByClient.set(client, recent);

    // Opportunistic prune: a long-running process under attack would otherwise
    // accumulate one entry per distinct source address forever.
    if (this.hitsByClient.size > MAX_TRACKED_CLIENTS) {
      for (const [key, timestamps] of this.hitsByClient) {
        if (timestamps.every((timestamp) => timestamp <= windowStart)) {
          this.hitsByClient.delete(key);
        }
      }
    }
  }
}
