/**
 * Freezes the clock for the API unit suite.
 *
 * The service layer is full of windows measured against the wall clock: the 24h
 * unverified-account TTL, the one-hour resend limit, refresh-token expiry, and
 * the telephony rate limiter. A fixture that seeds an *absolute* date therefore
 * silently changes meaning as time passes. That already happened once:
 * `registration.service.spec.ts` seeded `created_at` as a literal date and began
 * failing 20 tests the moment the wall clock moved past 24 hours after that date,
 * having passed only because of when it happened to be run.
 *
 * Freezing `Date` makes that class of bug unrepresentable rather than merely
 * unlikely. Every window test already computes its ages relative to `Date.now()`,
 * so pinning the instant leaves their intent intact: 25 hours ago is still 25
 * hours ago.
 *
 * Only `Date` is faked. `doNotFake` keeps every real timer, so promises,
 * `setTimeout`, and `process.hrtime` behave normally; faking those would stall
 * the async tests that this suite is mostly made of. The performance suite has
 * its own Jest config and deliberately does not load this file, because it needs
 * a real clock to generate run-scoped fixture values.
 */
jest.useFakeTimers({
  doNotFake: [
    'hrtime',
    'nextTick',
    'performance',
    'queueMicrotask',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'requestIdleCallback',
    'cancelIdleCallback',
    'setImmediate',
    'clearImmediate',
    'setInterval',
    'clearInterval',
    'setTimeout',
    'clearTimeout',
  ],
});

jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
