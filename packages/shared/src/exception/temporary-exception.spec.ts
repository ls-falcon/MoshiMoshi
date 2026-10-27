import {
  EXCEPTION_DURATION_MINUTES,
  EXCEPTION_LABELS,
  MINUTE_MS,
  exceptionEndNotice,
  exceptionExpiry,
  formatRemaining,
  isExceptionActive,
  isExceptionDuration,
  isExceptionMode,
  remainingMinutes,
} from './temporary-exception';
import type { TemporaryException } from './temporary-exception';

const NOW = new Date('2026-10-27T12:00:00.000Z');

function window(overrides: Partial<TemporaryException> = {}): TemporaryException {
  return {
    mode: 'DIRECT_RING',
    startedAt: NOW.toISOString(),
    expiresAt: new Date(NOW.getTime() + 15 * MINUTE_MS).toISOString(),
    ...overrides,
  };
}

describe('temporary exception contract (Spec 020)', () => {
  it('offers exactly the three decided durations (RF-1)', () => {
    expect([...EXCEPTION_DURATION_MINUTES]).toEqual([15, 30, 60]);
    expect(isExceptionDuration(15)).toBe(true);
    expect(isExceptionDuration(45)).toBe(false);
    expect(isExceptionDuration('15')).toBe(false);
  });

  it('accepts only the two modes (RF-2)', () => {
    expect(isExceptionMode('DIRECT_RING')).toBe(true);
    expect(isExceptionMode('BASIC_SCREENING')).toBe(true);
    expect(isExceptionMode('BLOCK_ALL')).toBe(false);
  });

  it('computes the expiry from the chosen duration', () => {
    expect(exceptionExpiry(30, NOW)).toBe('2026-10-27T12:30:00.000Z');
    expect(exceptionExpiry(60, NOW)).toBe('2026-10-27T13:00:00.000Z');
  });

  it('treats the timestamp, not a flag, as the authority (RF-10)', () => {
    const active = window();

    expect(isExceptionActive(active, NOW)).toBe(true);
    expect(isExceptionActive(active, new Date(NOW.getTime() + 15 * MINUTE_MS))).toBe(false);
    expect(isExceptionActive(null)).toBe(false);
  });

  it('rounds the remaining time up and never goes negative (RF-13)', () => {
    const active = window();

    expect(remainingMinutes(active, NOW)).toBe(15);
    expect(remainingMinutes(active, new Date(NOW.getTime() + 14 * MINUTE_MS))).toBe(1);
    expect(remainingMinutes(active, new Date(NOW.getTime() + 16 * MINUTE_MS))).toBe(0);
    expect(formatRemaining(active, NOW)).toBe('Termina en 15 min');
    expect(formatRemaining(active, new Date(NOW.getTime() + 16 * MINUTE_MS))).toBe('');
  });

  it('states the same restoration message for expiry and cancel (RF-12)', () => {
    expect(exceptionEndNotice('expired')).toContain('El filtrado normal está de vuelta');
    expect(exceptionEndNotice('cancelled')).toContain('El filtrado normal está de vuelta');
    expect(exceptionEndNotice('expired')).not.toBe(exceptionEndNotice('cancelled'));
  });

  it('exposes Spanish labels only, frozen so the UI cannot redefine them (RF-17)', () => {
    expect(Object.isFrozen(EXCEPTION_LABELS)).toBe(true);
    expect(EXCEPTION_LABELS.cancel).toBe('Cancelar excepción');
    expect(EXCEPTION_LABELS.modeTitle).toBe('¿Cómo tratamos las llamadas desconocidas?');
  });
});
