import { CODE_VALIDITY_SECONDS, formatCountdown, secondsRemaining } from './countdown';

describe('CODE_VALIDITY_SECONDS', () => {
  it('is the ten-minute validity window owned by the Telnyx profile (RF-9)', () => {
    expect(CODE_VALIDITY_SECONDS).toBe(600);
  });
});

describe('formatCountdown', () => {
  it('formats the full window as 10:00', () => {
    expect(formatCountdown(600)).toBe('10:00');
  });

  it('zero-pads both the minutes and the seconds', () => {
    expect(formatCountdown(65)).toBe('01:05');
    expect(formatCountdown(9)).toBe('00:09');
  });

  it('formats the final second as 00:01', () => {
    expect(formatCountdown(1)).toBe('00:01');
  });

  it('never renders a negative clock', () => {
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(-5)).toBe('00:00');
  });
});

describe('secondsRemaining', () => {
  it('rounds up so the timer reads 10:00 for the whole first second', () => {
    expect(secondsRemaining(60_000, 0)).toBe(60);
    expect(secondsRemaining(60_000, 1)).toBe(60);
    expect(secondsRemaining(60_000, 1_000)).toBe(59);
  });

  it('returns zero once the deadline has passed', () => {
    expect(secondsRemaining(1_000, 1_000)).toBe(0);
    expect(secondsRemaining(1_000, 5_000)).toBe(0);
  });
});
