import { COUNTRY_CALLING_CODES, SUPPORTED_COUNTRY_CODES } from './normalize';

/**
 * Spec 007: prefix blocklist evaluation, shared by the backend signaling filter
 * and the mobile offline matcher.
 *
 * This module lives in `packages/shared` for the same reason the E.164 helpers
 * do (Constitution §7, AGENTS.md §2.7): both platforms must reach the identical
 * verdict for a given number, or the device and the network would disagree about
 * whether a call should ring.
 *
 * ## Matching is `startsWith`, never a pattern
 *
 * RF-5 is explicit and this is the security-relevant decision in the spec. A
 * prefix is by definition a run of leading digits, so a plain `startsWith` on the
 * composed `+{callingCode}{prefix}` string is both sufficient and total. The
 * tempting alternative, a SQL `LIKE 'prefix%'` or a regular expression, is
 * rejected for two separate reasons. It is pattern semantics, which RF-5 forbids.
 * And a user-supplied pattern is a ReDoS surface: a crafted "prefix" of nested
 * quantifiers against a long caller id would burn CPU on the signaling path,
 * which has a 300 ms budget (RF-18) and sits in front of every inbound call.
 *
 * ## Country is part of the key
 *
 * `14` means nothing on its own. The same digits address a different range in a
 * different country, so an entry is only ever the pair (country, prefix) and
 * matching composes the calling code first. A US toll-free range must never be
 * caught by a Peruvian rule.
 */

/** Only digits may be stored as a prefix (RF-4, RF-5). */
export const PREFIX_DIGITS_PATTERN = /^\d+$/;

const COUNTRY_CODE_PATTERN = /^[A-Za-z]{2}$/;

/** Digits of a calling code, so "+5114" can be split back apart safely. */
function callingCodeDigits(countryCode: string): string {
  const normalized = countryCode.toUpperCase();
  const code = COUNTRY_CALLING_CODES[normalized];
  if (!code) {
    throw new Error(
      `Código de país no soportado: "${normalized}". Agrega su código de llamada en normalize.ts.`,
    );
  }
  return code;
}

/** A normalized, validated prefix entry. */
export interface ValidatedPrefix {
  countryCode: string;
  prefix: string;
}

export type PrefixSubsumptionAction = 'create' | 'replace';

export interface PrefixSubsumptionResult {
  action: PrefixSubsumptionAction;
  /** Rows a broader new prefix absorbs (RF-8). */
  subsumedIds: number[];
}

/** A stored prefix as both platforms hold it. */
export interface StoredPrefix {
  prefixId: number;
  countryCode: string;
  prefix: string;
  isActive: boolean;
}

export interface PrefixMatch {
  prefixId: number;
  countryCode: string;
  prefix: string;
  /** The number prefix that produced the match, for logs and the history view. */
  blockedNumber: string;
}

/**
 * RF-1, RF-2, RF-3, RF-4: normalizes and rejects invalid input.
 *
 * @throws {Error} with a Spanish, user-presentable message. These strings are
 * surfaced directly by the mobile form, so they must read as copy rather than as
 * diagnostics.
 */
export function validatePrefixInput(countryCode: string, prefixDigits: string): ValidatedPrefix {
  const normalizedCountry = (countryCode ?? '').trim().toUpperCase();

  if (!COUNTRY_CODE_PATTERN.test(normalizedCountry)) {
    throw new Error('El código de país debe tener 2 letras (ISO 3166-1 alpha-2).');
  }

  if (!SUPPORTED_COUNTRY_CODES.includes(normalizedCountry)) {
    throw new Error(`El código de país "${normalizedCountry}" no está soportado.`);
  }

  // Pasting "1-4 4" or " 14 " is normal; only the digits are meaningful.
  const digits = (prefixDigits ?? '').replace(/[\s\-().]/g, '');

  if (digits.length === 0) {
    throw new Error('Ingresa al menos 1 dígito después del código de país.');
  }

  if (!PREFIX_DIGITS_PATTERN.test(digits)) {
    throw new Error('El prefijo solo puede contener dígitos.');
  }

  // RF-3: a prefix equal to the whole calling code is a blanket country block.
  if (digits === callingCodeDigits(normalizedCountry)) {
    throw new Error(
      `No puedes bloquear el país completo. Usa al menos 1 dígito después del código ${callingCodeDigits(
        normalizedCountry,
      )}.`,
    );
  }

  return { countryCode: normalizedCountry, prefix: digits };
}

/**
 * RF-5, RF-19: the country a number belongs to, from its calling code.
 *
 * The device needs this before it can query its prefix table: without the country
 * it would have to scan every rule for the user, which is exactly what the
 * `(country_code, prefix)` index exists to avoid. Matching the longest calling
 * code first is what makes `+1` (US/CA) not shadow a longer sibling.
 *
 * Returns null for a number whose calling code is not in the table, which callers
 * treat as "no rules can apply" rather than as an error.
 */
export function resolveCountryFromNumber(
  phoneNumber: string,
): { countryCode: string; subscriberNumber: string } | null {
  const value = typeof phoneNumber === 'string' ? phoneNumber.trim() : '';
  if (!value.startsWith('+')) {
    return null;
  }
  const digits = value.slice(1);

  // Longest first so +1xxx is preferred over +1 when both are configured.
  const candidates = Object.entries(COUNTRY_CALLING_CODES).sort(
    (a, b) => b[1].length - a[1].length,
  );

  for (const [countryCode, callingCode] of candidates) {
    if (digits.startsWith(callingCode)) {
      return { countryCode, subscriberNumber: digits.slice(callingCode.length) };
    }
  }

  return null;
}

/** RF-5: the string both matching and storage agree on: `+{callingCode}{prefix}`. */
export function composeBlockedNumber(countryCode: string, prefix: string): string {
  return `+${callingCodeDigits(countryCode)}${prefix}`;
}

/**
 * RF-5, RF-10: plain leading-character comparison.
 *
 * Filtering by country first is what keeps the candidate set small (RF-19): only
 * the entries sharing the caller's country calling code are examined, and the
 * composite index is keyed on exactly that.
 */
export function matchBlockedPrefix(
  originNumber: string,
  prefixes: readonly StoredPrefix[],
): PrefixMatch | null {
  const candidate = typeof originNumber === 'string' ? originNumber.trim() : '';
  if (!candidate.startsWith('+')) {
    return null;
  }

  for (const entry of prefixes) {
    if (!entry.isActive) continue;

    let blockedNumber: string;
    try {
      blockedNumber = composeBlockedNumber(entry.countryCode, entry.prefix);
    } catch {
      // An entry with an unsupported country cannot match anything; skipping it
      // keeps one bad row from breaking evaluation of an entire call.
      continue;
    }

    if (candidate.startsWith(blockedNumber)) {
      return {
        prefixId: entry.prefixId,
        countryCode: entry.countryCode,
        prefix: entry.prefix,
        blockedNumber,
      };
    }
  }

  return null;
}

/** Convenience predicate for callers that only need the boolean (RF-10). */
export function isPrefixBlocked(
  originNumber: string,
  prefixes: readonly StoredPrefix[],
): boolean {
  return matchBlockedPrefix(originNumber, prefixes) !== null;
}

/**
 * RF-6, RF-7, RF-8: decides whether a new prefix may be added and what it absorbs.
 *
 * The three rules are ordered because they overlap. An exact duplicate is also
 * trivially "covered by a shorter-or-equal prefix", so it is reported as a
 * duplicate rather than as redundant; the user deserves the accurate message.
 *
 * @param existing prefixes already registered, optionally narrowed to one country
 * @param newPrefix validated digits for the candidate
 * @param countryCode when supplied, restricts evaluation to that country, so a
 *   rule in another country cannot make this one redundant
 * @throws {Error} with a Spanish message on duplicate (RF-6) or redundant (RF-7)
 */
export function resolvePrefixSubsumption(
  existing: readonly StoredPrefix[],
  newPrefix: string,
  countryCode?: string,
): PrefixSubsumptionResult {
  const scope = countryCode
    ? existing.filter((entry) => entry.countryCode.toUpperCase() === countryCode.toUpperCase())
    : existing;

  const active = scope.filter((entry) => entry.isActive);

  if (active.some((entry) => entry.prefix === newPrefix)) {
    throw new Error('Este prefijo ya está registrado para ese país.');
  }

  // RF-7: an existing prefix that is a leading substring of the candidate
  // already covers it, so adding it would change nothing.
  const covering = active.find((entry) => newPrefix.startsWith(entry.prefix));
  if (covering) {
    throw new Error(
      `El prefijo ${covering.prefix} ya cubre este rango; el nuevo es redundante.`,
    );
  }

  // RF-8: the candidate is broader, so it absorbs any existing prefix it contains.
  const subsumedIds = active
    .filter((entry) => entry.prefix.startsWith(newPrefix))
    .map((entry) => entry.prefixId);

  return {
    action: subsumedIds.length > 0 ? 'replace' : 'create',
    subsumedIds,
  };
}