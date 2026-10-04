import {
  PREFIX_DIGITS_PATTERN,
  composeBlockedNumber,
  isPrefixBlocked,
  matchBlockedPrefix,
  resolveCountryFromNumber,
  resolvePrefixSubsumption,
  validatePrefixInput,
} from './prefix-matcher';

const PE = 'PE';
const US = 'US';

describe('validatePrefixInput (Spec 007 RF-1, RF-2, RF-3, RF-4)', () => {
  it('accepts a single digit after the country code (RF-2)', () => {
    expect(validatePrefixInput(PE, '1')).toEqual({ countryCode: 'PE', prefix: '1' });
  });

  it('accepts a longer digit run', () => {
    expect(validatePrefixInput(PE, '1444')).toEqual({ countryCode: 'PE', prefix: '1444' });
  });

  it('uppercases a lowercase country code (RF-4)', () => {
    expect(validatePrefixInput('pe', '14').countryCode).toBe('PE');
  });

  it('strips separators a user may paste, keeping digits only (RF-4)', () => {
    expect(validatePrefixInput(PE, ' 1-4 4 ').prefix).toBe('144');
  });

  it('rejects a country code that is not two letters (RF-1)', () => {
    expect(() => validatePrefixInput('PER', '1')).toThrow(/c[oó]digo de pa[ií]s/i);
    expect(() => validatePrefixInput('', '1')).toThrow();
  });

  it('rejects an empty prefix (RF-3)', () => {
    expect(() => validatePrefixInput(PE, '')).toThrow(/d[ií]gito/i);
  });

  it('rejects a country-block, which is exactly the calling code (RF-3)', () => {
    // +51 with no digits after it would silence an entire country.
    expect(() => validatePrefixInput(PE, '51')).toThrow(/pa[ií]s completo/i);
  });

  it('rejects a prefix containing a leading plus (RF-4)', () => {
    expect(() => validatePrefixInput(PE, '+14')).toThrow();
  });

  it('rejects non-numeric characters (RF-1)', () => {
    expect(() => validatePrefixInput(PE, '1a4')).toThrow();
    expect(() => validatePrefixInput(PE, '*')).toThrow();
  });

  it('strips dots, which are legitimate phone separators', () => {
    // "+51.987.654.321" is normal input, so a dot must normalize away rather
    // than be rejected.
    expect(validatePrefixInput(PE, '1.4').prefix).toBe('14');
  });

  it('rejects regex metacharacters outright rather than treating them as a pattern', () => {
    // RF-5: a prefix is a digit run, never a pattern. If '*' or '+' could be
    // stored, the value would behave as a wildcard at match time.
    expect(() => validatePrefixInput(PE, '1*')).toThrow();
    expect(() => validatePrefixInput(PE, '1+4')).toThrow();
    expect(() => validatePrefixInput(PE, '1|4')).toThrow();
    expect(() => validatePrefixInput(PE, '^1')).toThrow();
  });

  it('exposes the digits-only pattern it enforces', () => {
    expect('1444').toMatch(PREFIX_DIGITS_PATTERN);
    expect('14 44').not.toMatch(PREFIX_DIGITS_PATTERN);
  });
});

describe('composeBlockedNumber (Spec 007 RF-5)', () => {
  it('composes the calling code with the prefix digits', () => {
    expect(composeBlockedNumber(PE, '14')).toBe('+5114');
  });

  it('uses the shared country calling code table', () => {
    expect(composeBlockedNumber(US, '800')).toBe('+1800');
  });
});

describe('resolveCountryFromNumber (Spec 007 RF-5, RF-19)', () => {
  it('resolves the country from the calling code', () => {
    expect(resolveCountryFromNumber('+51149876543')).toEqual({
      countryCode: 'PE',
      subscriberNumber: '149876543',
    });
  });

  it('prefers the longest matching calling code', () => {
    // +1 is configured for the US; a longer sibling must win over a bare prefix.
    expect(resolveCountryFromNumber('+18005551234')?.countryCode).toBe('US');
  });

  it('returns null for an unknown calling code or a non-E.164 value', () => {
    expect(resolveCountryFromNumber('+999123456')).toBeNull();
    expect(resolveCountryFromNumber('5199987654')).toBeNull();
    expect(resolveCountryFromNumber('')).toBeNull();
  });
});

describe('matchBlockedPrefix (Spec 007 RF-5)', () => {
  // PE + 51 with prefix "14" composes to "+5114"; US + 1 with "800" to "+1800".
  const entries = [
    { prefixId: 1, countryCode: PE, prefix: '14', isActive: true },
    { prefixId: 2, countryCode: US, prefix: '800', isActive: true },
  ];

  it('matches a number from the same country (RF-10)', () => {
    const match = matchBlockedPrefix('+51149876543', entries);

    expect(match).not.toBeNull();
    expect(match?.prefixId).toBe(1);
    expect(match?.blockedNumber).toBe('+5114');
  });

  it('matches the other country on its own rule', () => {
    expect(matchBlockedPrefix('+18005551234', entries)?.prefixId).toBe(2);
  });

  it('does not match a country whose digits merely look similar (RF-5 edge case)', () => {
    // "+1140..." carries the digits 1,1,4,0 after the plus but is not a
    // Peruvian number, so the Peru rule must not catch it.
    expect(matchBlockedPrefix('+11400000000', entries)).toBeNull();
    expect(matchBlockedPrefix('+14000000000', entries)).toBeNull();
  });

  it('does not match a same-country number outside the range', () => {
    expect(matchBlockedPrefix('+51900000000', entries)).toBeNull();
  });

  it('ignores inactive prefixes (RF-9)', () => {
    const inactive = [{ prefixId: 1, countryCode: PE, prefix: '14', isActive: false }];

    expect(matchBlockedPrefix('+51149876543', inactive)).toBeNull();
  });

  it('returns null for a country with no prefixes (RF-19)', () => {
    expect(matchBlockedPrefix('+34612345678', entries)).toBeNull();
  });

  it('skips an entry with an unsupported country instead of failing the call', () => {
    const corrupted = [
      ...entries,
      { prefixId: 3, countryCode: 'ZZ', prefix: '1', isActive: true },
    ];

    expect(matchBlockedPrefix('+51149876543', corrupted)?.prefixId).toBe(1);
  });

  it('tolerates a malformed origin without throwing (RF-5)', () => {
    expect(() => matchBlockedPrefix('not-a-number', entries)).not.toThrow();
    expect(matchBlockedPrefix('not-a-number', entries)).toBeNull();
    expect(matchBlockedPrefix('', entries)).toBeNull();
  });
});

describe('isPrefixBlocked (Spec 007 RF-5, RF-10)', () => {
  const entries = [{ prefixId: 1, countryCode: PE, prefix: '14', isActive: true }];

  it('reports whether any prefix blocks the number', () => {
    expect(isPrefixBlocked('+51149876543', entries)).toBe(true);
    expect(isPrefixBlocked('+51900000000', entries)).toBe(false);
  });
});

describe('resolvePrefixSubsumption (Spec 007 RF-6, RF-7, RF-8)', () => {
  const entry = (id: number, prefix: string, countryCode = PE) => ({
    prefixId: id,
    countryCode,
    prefix,
    isActive: true,
  });

  it('accepts a brand new prefix, replacing nothing', () => {
    expect(resolvePrefixSubsumption([], '14')).toEqual({ action: 'create', subsumedIds: [] });
  });

  it('rejects an exact duplicate (RF-6)', () => {
    expect(() => resolvePrefixSubsumption([entry(1, '14')], '14')).toThrow(/ya est[aá]/i);
  });

  it('rejects a narrower prefix when a shorter one exists (RF-7)', () => {
    expect(() => resolvePrefixSubsumption([entry(1, '1')], '14')).toThrow(/redundante/i);
  });

  it('reports the ids a broader prefix subsumes (RF-8)', () => {
    const result = resolvePrefixSubsumption([entry(1, '14'), entry(2, '1444')], '1');

    expect(result.action).toBe('replace');
    expect(result.subsumedIds).toEqual([1, 2]);
  });

  it('treats an identical-length different prefix as independent', () => {
    // 14 and 15 overlap only at "1", which is not stored, so neither subsumes.
    expect(resolvePrefixSubsumption([entry(1, '14')], '15')).toEqual({
      action: 'create',
      subsumedIds: [],
    });
  });

  it('only considers the same country (RF-5 edge case)', () => {
    // US "1" must not make a Peruvian "14" redundant.
    expect(resolvePrefixSubsumption([entry(1, '1', US)], '14', PE)).toEqual({
      action: 'create',
      subsumedIds: [],
    });
  });

  it('scopes evaluation to one country when one is supplied', () => {
    const result = resolvePrefixSubsumption([entry(1, '14', US)], '1', PE);

    expect(result.action).toBe('create');
  });

  it('ignores inactive entries when deciding subsumption', () => {
    const stale = [{ ...entry(1, '1'), isActive: false }];

    expect(resolvePrefixSubsumption(stale, '14')).toEqual({ action: 'create', subsumedIds: [] });
  });

  it('does not consider an entry subsuming itself a replacement', () => {
    const result = resolvePrefixSubsumption([entry(1, '144')], '14');

    expect(result.action).toBe('replace');
    expect(result.subsumedIds).toEqual([1]);
  });
});