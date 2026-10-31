import { callDurationLabel, formatAbsoluteCallTime, formatRelativeCallTime } from './formatCallTime';

/**
 * `jest.setup.js` pins `TZ=UTC`, so these are exact local-time assertions rather
 * than loose patterns. That is deliberate: under a machine timezone such as
 * `America/Lima` (UTC-5), the `Ayer` and `Hoy` boundaries would shift and these
 * expectations would fail, which is exactly the flakiness the pin removes.
 */
const NOW = new Date('2026-10-02T15:00:00.000Z');

describe('formatRelativeCallTime', () => {
  it('labels a call from today with its local time', () => {
    expect(formatRelativeCallTime('2026-10-02T12:01:00.000Z', NOW)).toBe('Hoy, 12:01');
  });

  it('labels a call from yesterday', () => {
    expect(formatRelativeCallTime('2026-10-01T22:30:00.000Z', NOW)).toBe('Ayer, 22:30');
  });

  it('labels a call earlier today as today, not yesterday', () => {
    // The boundary case: same calendar day, earlier wall-clock time.
    expect(formatRelativeCallTime('2026-10-02T00:05:00.000Z', NOW)).toBe('Hoy, 00:05');
  });

  it('labels an older call with day and month', () => {
    expect(formatRelativeCallTime('2026-09-28T08:05:00.000Z', NOW)).toBe('28 sep, 08:05');
  });

  it('falls back to a neutral label for an unparsable timestamp', () => {
    expect(formatRelativeCallTime('not-a-date', NOW)).toBe('Hora desconocida');
  });

  it('keeps a future timestamp renderable instead of throwing', () => {
    expect(formatRelativeCallTime('2026-10-03T10:00:00.000Z', NOW)).toBe('03 oct, 10:00');
  });

  it('formats midnight as 00:00', () => {
    expect(formatRelativeCallTime('2026-10-02T00:00:00.000Z', NOW)).toBe('Hoy, 00:00');
  });
});

describe('formatAbsoluteCallTime', () => {
  it('shows the full date with the year for the detail screen (Spec 004 RF-23)', () => {
    expect(formatAbsoluteCallTime('2026-09-28T08:05:00.000Z')).toBe('28 sep 2026, 08:05');
  });

  it('falls back to a neutral label for an unparsable timestamp', () => {
    expect(formatAbsoluteCallTime('not-a-date')).toBe('Hora desconocida');
  });
});

describe('callDurationLabel', () => {
  it('renders mm:ss for an ended call and the in-progress marker for a live one', () => {
    expect(
      callDurationLabel({ endedAt: '2026-10-02T12:01:05.000Z', durationSeconds: 65 }),
    ).toBe('01:05');
    expect(callDurationLabel({ endedAt: null, durationSeconds: 0 })).toBe('En curso');
  });
});