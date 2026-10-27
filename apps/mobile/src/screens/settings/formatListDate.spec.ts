import { formatAddedDate, UNKNOWN_ADDED_DATE } from './formatListDate';

describe('formatAddedDate', () => {
  it('formats an ISO instant as a short Spanish date', () => {
    const localInstant = new Date(2026, 9, 20, 12, 0, 0).toISOString();
    expect(formatAddedDate(localInstant)).toBe('20 oct 2026');
  });

  it('falls back instead of rendering Invalid Date', () => {
    expect(formatAddedDate('not-a-date')).toBe(UNKNOWN_ADDED_DATE);
  });
});
