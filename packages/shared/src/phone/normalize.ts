/**
 * Canonical E.164 phone number utilities.
 *
 * Rule (Constitution §7, AGENTS.md §2.6):
 *   All phone numbers must be validated and converted to strict E.164 format
 *   (e.g. +51999999999) before storage, caching, or string comparison in both
 *   SQLite and PostgreSQL.
 *
 * This is the SINGLE implementation that must be used by both `apps/mobile`
 * and `apps/api`. Duplicating this logic in either app is a violation.
 *
 * E.164 format rules:
 *   - Starts with +
 *   - Followed by 1–15 digits (country code + subscriber number)
 *   - No spaces, dashes, parentheses, or other punctuation
 */

/** Country calling codes keyed by ISO 3166-1 alpha-2 code (subset used in the app). */
export const COUNTRY_CALLING_CODES: Readonly<Record<string, string>> = {
  PE: '51',
  US: '1',
  MX: '52',
  CO: '57',
  AR: '54',
  CL: '56',
  BR: '55',
  EC: '593',
  BO: '591',
  PY: '595',
  UY: '598',
  VE: '58',
  // extend as needed
};

/** ISO 3166-1 alpha-2 codes that {@link normalizePhoneNumber} can resolve a national number for. */
export const SUPPORTED_COUNTRY_CODES: readonly string[] = Object.freeze(
  Object.keys(COUNTRY_CALLING_CODES),
);

/**
 * Strict E.164 regex:
 *   ^   — start
 *   \+  — literal plus
 *   \d{1,15} — 1–15 digits (ITU-T E.164 maximum is 15 digits total)
 *   $   — end
 */
const E164_REGEX = /^\+\d{1,15}$/;

/**
 * Returns `true` when `value` is already a valid, strict E.164 string.
 * Does NOT attempt any normalisation.
 *
 * @param value - Raw string to inspect.
 */
export function isValidE164(value: string): boolean {
  return E164_REGEX.test(value);
}

/**
 * Normalises any common phone number representation into strict E.164 format.
 *
 * Accepted inputs (examples for Peru +51):
 *   - "+51999999999"        → "+51999999999"  (already canonical)
 *   - "+51 999 999 999"     → "+51999999999"  (spaces stripped)
 *   - "+51-999-999-999"     → "+51999999999"  (hyphens stripped)
 *   - "(+51) 999-999-999"   → "+51999999999"  (parens + hyphens stripped)
 *   - "0051999999999"       → "+51999999999"  (00 trunk prefix → +)
 *   - "0999999999" (PE)     → "+51999999999"  (national leading zero + country hint)
 *
 * @param raw         - The raw phone number string to normalise.
 * @param countryHint - Optional ISO 3166-1 alpha-2 country code (e.g. "PE").
 *                      Required when `raw` is in national format without a
 *                      country code or 00 trunk prefix.
 * @returns The normalised E.164 string.
 * @throws {Error} When the input cannot be converted into a valid E.164 number.
 */
export function normalizePhoneNumber(raw: string, countryHint?: string): string {
  if (!raw || raw.trim() === '') {
    throw new Error('Phone number must not be empty.');
  }

  // Step 1: strip outer whitespace
  let value = raw.trim();

  // Step 2: remove all characters that are NOT digits, +, or leading indicators
  //         We'll peel out the + first if present, then strip formatting chars.
  const hasLeadingPlus = value.startsWith('+');

  // Strip formatting punctuation: spaces, hyphens, dots, parentheses
  // Keep only digits (and the leading + which we track separately)
  value = value.replace(/[\s\-().]/g, '');

  // Step 3: resolve trunk / international prefixes
  if (value.startsWith('+')) {
    // Already has +, strip it to get the digits
    value = value.slice(1);
  } else if (value.startsWith('00')) {
    // International trunk prefix 00 → +
    value = value.slice(2);
  } else if (countryHint) {
    // National format: strip leading 0 if present, then prepend country code
    const callingCode = COUNTRY_CALLING_CODES[countryHint.toUpperCase()];
    if (!callingCode) {
      throw new Error(
        `Unsupported country hint: "${countryHint}". ` +
          `Please add the calling code to COUNTRY_CALLING_CODES in normalize.ts.`,
      );
    }
    if (value.startsWith('0')) {
      value = value.slice(1); // remove national leading zero
    }
    value = callingCode + value;
  } else if (!hasLeadingPlus) {
    // No country info at all — cannot determine country code
    throw new Error(
      `Cannot normalise "${raw}" to E.164: no leading "+", no "00" trunk prefix, ` +
        `and no countryHint was provided.`,
    );
  }

  // At this point `value` should be pure digits (no +)
  // Validate that we have only digits left
  if (!/^\d+$/.test(value)) {
    throw new Error(
      `Phone number "${raw}" contains invalid characters after normalisation: "${value}".`,
    );
  }

  // Validate length: E.164 allows at most 15 digits total
  if (value.length < 2 || value.length > 15) {
    throw new Error(
      `Normalised phone number "${value}" has ${value.length} digit(s); ` +
        `E.164 requires between 2 and 15 digits.`,
    );
  }

  const e164 = `+${value}`;

  // Final guard
  if (!isValidE164(e164)) {
    throw new Error(`Could not produce a valid E.164 number from input "${raw}".`);
  }

  return e164;
}
