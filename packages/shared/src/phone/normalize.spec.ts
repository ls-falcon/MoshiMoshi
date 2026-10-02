import {
  COUNTRY_CALLING_CODES,
  SUPPORTED_COUNTRY_CODES,
  normalizePhoneNumber,
  isValidE164,
} from './normalize';

// ─── isValidE164 ──────────────────────────────────────────────────────────────

describe('isValidE164', () => {
  it('returns true for a canonical E.164 number (Peru)', () => {
    expect(isValidE164('+51999999999')).toBe(true);
  });

  it('returns true for a US number', () => {
    expect(isValidE164('+12025551234')).toBe(true);
  });

  it('returns true for minimum valid length (+1 digit)', () => {
    // E.164 minimum: country code 1 digit + subscriber 1 digit = +XX
    expect(isValidE164('+11')).toBe(true);
  });

  it('returns true for maximum valid length (15 digits total)', () => {
    expect(isValidE164('+123456789012345')).toBe(true);
  });

  it('returns false for a number that is too long (>15 digits)', () => {
    expect(isValidE164('+1234567890123456')).toBe(false);
  });

  it('returns false for a number without leading +', () => {
    expect(isValidE164('51999999999')).toBe(false);
  });

  it('returns false for an empty string', () => {
    expect(isValidE164('')).toBe(false);
  });

  it('returns false for a number with letters', () => {
    expect(isValidE164('+519999ABC99')).toBe(false);
  });

  it('returns false for a number with spaces', () => {
    expect(isValidE164('+51 999 999 999')).toBe(false);
  });

  it('returns false for a number that is only a plus sign', () => {
    expect(isValidE164('+')).toBe(false);
  });
});

// ─── normalizePhoneNumber ─────────────────────────────────────────────────────

describe('normalizePhoneNumber', () => {
  // Happy path: already canonical
  it('returns unchanged a number already in E.164 format', () => {
    expect(normalizePhoneNumber('+51999999999')).toBe('+51999999999');
  });

  // Whitespace removal
  it('strips leading/trailing whitespace', () => {
    expect(normalizePhoneNumber('  +51999999999  ')).toBe('+51999999999');
  });

  it('strips inner spaces (e.g. +51 999 999 999)', () => {
    expect(normalizePhoneNumber('+51 999 999 999')).toBe('+51999999999');
  });

  // Punctuation removal
  it('removes hyphens', () => {
    expect(normalizePhoneNumber('+51-999-999-999')).toBe('+51999999999');
  });

  it('removes parentheses around country/area code', () => {
    expect(normalizePhoneNumber('(+51) 999-999-999')).toBe('+51999999999');
  });

  it('removes dots', () => {
    expect(normalizePhoneNumber('+51.999.999.999')).toBe('+51999999999');
  });

  it('handles combined formatting characters', () => {
    expect(normalizePhoneNumber('(+51) 999 999-999')).toBe('+51999999999');
  });

  // International prefix replacement
  it('converts 00 trunk prefix to + (e.g. 0051999999999 → +51999999999)', () => {
    expect(normalizePhoneNumber('0051999999999')).toBe('+51999999999');
  });

  // National leading zero stripping when country hint provided
  it('strips a leading national zero when country hint is PE', () => {
    // Peru national format: 0999999999 → +51999999999
    expect(normalizePhoneNumber('0999999999', 'PE')).toBe('+51999999999');
  });

  it('strips a leading national zero when country hint is US', () => {
    // Hypothetical: 02025551234 → +12025551234
    expect(normalizePhoneNumber('02025551234', 'US')).toBe('+12025551234');
  });

  // Already E.164 — no double processing
  it('does not double-add + when already present', () => {
    expect(normalizePhoneNumber('+51999999999')).toBe('+51999999999');
  });

  // Error cases
  it('throws when the result cannot be parsed into valid E.164', () => {
    // Pure garbage
    expect(() => normalizePhoneNumber('not-a-number')).toThrow();
  });

  it('throws when the string is empty', () => {
    expect(() => normalizePhoneNumber('')).toThrow();
  });

  it('throws when the normalized number exceeds 15 digits', () => {
    // 16 digits after stripping → invalid
    expect(() => normalizePhoneNumber('+12345678901234567')).toThrow();
  });

  it('throws when the string has no digits at all', () => {
    expect(() => normalizePhoneNumber('(---)')).toThrow();
  });
});

// ─── Country code table ────────────────────────────────────────────────────────

describe('COUNTRY_CALLING_CODES / SUPPORTED_COUNTRY_CODES', () => {
  it('exposes every table key as a supported country code', () => {
    expect([...SUPPORTED_COUNTRY_CODES].sort()).toEqual(Object.keys(COUNTRY_CALLING_CODES).sort());
  });

  it('uses upper-case ISO 3166-1 alpha-2 keys', () => {
    for (const code of SUPPORTED_COUNTRY_CODES) {
      expect(code).toMatch(/^[A-Z]{2}$/);
    }
  });

  it('maps every supported country to a numeric calling code', () => {
    for (const code of SUPPORTED_COUNTRY_CODES) {
      expect(COUNTRY_CALLING_CODES[code]).toMatch(/^\d+$/);
    }
  });

  it('is frozen so consumers cannot widen or narrow the accepted set', () => {
    expect(Object.isFrozen(SUPPORTED_COUNTRY_CODES)).toBe(true);
  });

  it('cannot be used to smuggle a prototype key into the lookup', () => {
    expect(SUPPORTED_COUNTRY_CODES).not.toContain('__PROTO__');
    expect(() => normalizePhoneNumber('999999999', '__PROTO__' as string)).toThrow(
      /Unsupported country hint/,
    );
  });

  it('rejects a country hint that is absent from the table', () => {
    expect(() => normalizePhoneNumber('999999999', 'JP')).toThrow(/Unsupported country hint/);
  });
});
