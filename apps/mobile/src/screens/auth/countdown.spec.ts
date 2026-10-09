import { formatCountdown } from './countdown';

describe('formatCountdown', () => {
  it('formats a ten-minute span as 10:00', () => {
    expect(formatCountdown(600)).toBe('10:00');
  });

  it('zero-pads both the minutes and the seconds', () => {
    expect(formatCountdown(65)).toBe('01:05');
    expect(formatCountdown(9)).toBe('00:09');
  });

  it('formats the final second as 00:01', () => {
    expect(formatCountdown(1)).toBe('00:01');
  });

  it('never renders a negative or non-finite clock', () => {
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(-5)).toBe('00:00');
    expect(formatCountdown(Number.NaN)).toBe('00:00');
  });

  it('does not roll over an hour, so a long lockout still reads correctly', () => {
    expect(formatCountdown(3725)).toBe('62:05');
  });
});
