import { TooManyRequestsException } from '../../../common/exceptions/too-many-requests.exception';
import {
  TOKEN_REQUEST_LIMIT,
  TOKEN_REQUEST_WINDOW_MS,
  TelephonyRateLimiterService,
} from './telephony-rate-limiter.service';

/**
 * Spec 003 RF-6 unit suite: at most 10 token requests per rolling 5-minute
 * window, per user.
 *
 * Time is frozen and advanced explicitly, so the sliding window is asserted
 * deterministically instead of depending on wall-clock timing.
 */
describe('TelephonyRateLimiterService', () => {
  let service: TelephonyRateLimiterService;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    service = new TelephonyRateLimiterService();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('allows exactly ten requests within the window and rejects the eleventh (RF-6)', () => {
    for (let request = 1; request <= TOKEN_REQUEST_LIMIT; request += 1) {
      expect(() => service.consume(1)).not.toThrow();
    }

    expect(() => service.consume(1)).toThrow(TooManyRequestsException);
  });

  it('returns a Spanish 429 payload on rejection (RF-6, RF-14)', () => {
    for (let request = 1; request <= TOKEN_REQUEST_LIMIT; request += 1) {
      service.consume(1);
    }

    try {
      service.consume(1);
      throw new Error('expected the limiter to reject the eleventh request');
    } catch (error) {
      expect(error).toBeInstanceOf(TooManyRequestsException);
      expect((error as TooManyRequestsException).getStatus()).toBe(429);
      expect((error as TooManyRequestsException).message).toMatch(/demasiados tokens/i);
    }
  });

  it('counts each user independently (RF-6)', () => {
    for (let request = 1; request <= TOKEN_REQUEST_LIMIT; request += 1) {
      service.consume(1);
    }

    expect(() => service.consume(2)).not.toThrow();
  });

  it('forgets requests that fall out of the rolling window (RF-6)', () => {
    for (let request = 1; request <= TOKEN_REQUEST_LIMIT; request += 1) {
      service.consume(1);
    }
    expect(() => service.consume(1)).toThrow(TooManyRequestsException);

    jest.advanceTimersByTime(TOKEN_REQUEST_WINDOW_MS + 1);

    expect(() => service.consume(1)).not.toThrow();
  });

  it('still rejects while the window has not fully cleared (RF-6)', () => {
    for (let request = 1; request <= TOKEN_REQUEST_LIMIT; request += 1) {
      service.consume(1);
    }

    jest.advanceTimersByTime(TOKEN_REQUEST_WINDOW_MS - 1);

    expect(() => service.consume(1)).toThrow(TooManyRequestsException);
  });
});
