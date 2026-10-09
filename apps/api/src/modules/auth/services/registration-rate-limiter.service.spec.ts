import {
  MAX_TRACKED_CLIENTS,
  REGISTRATION_RATE_LIMIT,
  REGISTRATION_RATE_LIMIT_MESSAGE,
  REGISTRATION_RATE_WINDOW_MS,
  RegistrationRateLimiterService,
} from './registration-rate-limiter.service';
import { TooManyRequestsException } from '../../../common/exceptions/too-many-requests.exception';

const IP = '203.0.113.9';

describe('RegistrationRateLimiterService', () => {
  let limiter: RegistrationRateLimiterService;

  beforeEach(() => {
    limiter = new RegistrationRateLimiterService();
  });

  it('exposes a Spanish rejection message', () => {
    expect(REGISTRATION_RATE_LIMIT_MESSAGE).toMatch(/demasiadas cuentas/i);
  });

  it('allows requests up to the limit', () => {
    for (let i = 0; i < REGISTRATION_RATE_LIMIT; i += 1) {
      expect(() => limiter.consume(IP)).not.toThrow();
    }
  });

  it('rejects the request past the limit with a 429', () => {
    for (let i = 0; i < REGISTRATION_RATE_LIMIT; i += 1) limiter.consume(IP);

    expect(() => limiter.consume(IP)).toThrow(TooManyRequestsException);
  });

  it('counts each IP separately', () => {
    for (let i = 0; i < REGISTRATION_RATE_LIMIT; i += 1) limiter.consume(IP);

    expect(() => limiter.consume('198.51.100.7')).not.toThrow();
  });

  it('is a rolling window, not a fixed bucket', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-02T12:00:00.000Z'));
    for (let i = 0; i < REGISTRATION_RATE_LIMIT; i += 1) limiter.consume(IP);

    expect(() => limiter.consume(IP)).toThrow(TooManyRequestsException);

    // Just past the window since the *first* hit, it is forgotten.
    jest.advanceTimersByTime(REGISTRATION_RATE_WINDOW_MS + 1000);

    expect(() => limiter.consume(IP)).not.toThrow();
    jest.useRealTimers();
  });

  it('forgets hits individually rather than at a bucket boundary', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-02T12:00:00.000Z'));
    for (let i = 0; i < REGISTRATION_RATE_LIMIT; i += 1) limiter.consume(IP);

    jest.advanceTimersByTime(REGISTRATION_RATE_WINDOW_MS - 1000);
    expect(() => limiter.consume(IP)).toThrow(TooManyRequestsException);

    jest.advanceTimersByTime(2000);
    expect(() => limiter.consume(IP)).not.toThrow();
    jest.useRealTimers();
  });

  it('shares one bucket across unknown callers', () => {
    for (let i = 0; i < REGISTRATION_RATE_LIMIT; i += 1) limiter.consume('unknown');

    expect(() => limiter.consume('unknown')).toThrow(TooManyRequestsException);
  });

  it('never grows state without bound as IPs come and go', () => {
    for (let i = 0; i < 500; i += 1) limiter.consume(`10.0.0.${i % 256}`);

    expect(limiter.trackedClients).toBeLessThanOrEqual(256);
  });

  it('prunes stale buckets once the tracked-client cap is exceeded', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-02T12:00:00.000Z'));
    // Fill past the cap with distinct clients, then let the window pass.
    for (let i = 0; i < MAX_TRACKED_CLIENTS + 50; i += 1) {
      limiter.consume(`client-${i}`);
    }
    const beforePrune = limiter.trackedClients;
    expect(beforePrune).toBeGreaterThan(MAX_TRACKED_CLIENTS);

    jest.advanceTimersByTime(REGISTRATION_RATE_WINDOW_MS + 1000);
    // The next request trips the cap and sweeps every bucket that aged out.
    limiter.consume('trigger');

    expect(limiter.trackedClients).toBeLessThan(beforePrune);
    jest.useRealTimers();
  });
});
