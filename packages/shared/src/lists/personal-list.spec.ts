import {
  isPersonalListKind,
  MAX_PERSONAL_LIST_ENTRIES,
  parseListNumber,
  PERSONAL_LIST_ERROR_MESSAGES,
} from './personal-list';

describe('parseListNumber', () => {
  it('accepts an already canonical E.164 number', () => {
    expect(parseListNumber('+51999999999')).toEqual({
      ok: true,
      e164: '+51999999999',
    });
  });

  it('strips spaces, hyphens and parentheses', () => {
    expect(parseListNumber('(+51) 999-999-999')).toEqual({
      ok: true,
      e164: '+51999999999',
    });
  });

  it('accepts a national number with a country hint', () => {
    expect(parseListNumber('0999999999', 'PE')).toEqual({
      ok: true,
      e164: '+51999999999',
    });
  });

  it('rejects an empty or malformed value with one error code', () => {
    expect(parseListNumber('')).toEqual({
      ok: false,
      error: 'INVALID_NUMBER',
    });
    expect(parseListNumber('not a phone')).toEqual({
      ok: false,
      error: 'INVALID_NUMBER',
    });
    expect(parseListNumber('0999999999')).toEqual({
      ok: false,
      error: 'INVALID_NUMBER',
    });
  });

  it('rejects a number beyond the E.164 length limit', () => {
    expect(parseListNumber('+1234567890123456')).toEqual({
      ok: false,
      error: 'INVALID_NUMBER',
    });
  });
});

describe('personal list constants', () => {
  it('caps each list at 1,000 entries', () => {
    expect(MAX_PERSONAL_LIST_ENTRIES).toBe(1000);
  });

  it('ships Spanish error messages', () => {
    expect(PERSONAL_LIST_ERROR_MESSAGES.INVALID_NUMBER).toContain('válido');
    expect(PERSONAL_LIST_ERROR_MESSAGES.LIST_FULL).toContain('1000');
  });
});

describe('isPersonalListKind', () => {
  it('accepts the two kinds and nothing else', () => {
    expect(isPersonalListKind('ALLOW')).toBe(true);
    expect(isPersonalListKind('BLOCK')).toBe(true);
    expect(isPersonalListKind('allow')).toBe(false);
    expect(isPersonalListKind(undefined)).toBe(false);
  });
});
