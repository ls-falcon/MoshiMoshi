import { composeBlockedNumber, resolveCountryFromNumber } from '@moshimoshi/shared';

import { LOCAL_BLOCKED_PREFIX_TABLE } from '../database/schema';
import type { SqliteExecutor } from '../database/database';

/**
 * Spec 007 RF-5, RF-13, RF-18, RF-19: the offline prefix engine.
 *
 * ## Why this does not push the match into SQL
 *
 * The task plan suggested
 * `WHERE :callerNumber LIKE prefix || '%' AND is_active = 1`. That is deliberately
 * **not** used. RF-5 requires plain leading-character comparison and forbids
 * evaluating a prefix as a pattern, and SQLite's `LIKE`/`GLOB` are pattern
 * engines. Even though `%` at the end is equivalent to `startsWith` today, a
 * stored value containing `_` or `%` would silently become a wildcard, and the
 * two sides of the filter would disagree.
 *
 * So the query narrows to the caller's country — which is what the
 * `(country_code, prefix)` index exists for (RF-19) — and the comparison itself is
 * a `startsWith` in JavaScript, using the exact same shared `composeBlockedNumber`
 * the backend uses. The device and the network therefore cannot reach opposite
 * verdicts on the same number.
 *
 * ## Why the country is resolved first
 *
 * Without it the query would be a scan across every rule the user has. Resolving
 * it from the calling code turns the lookup into one indexed range, which is what
 * keeps evaluation inside the 5 ms budget of RF-18 even with hundreds of rules.
 */

/** A row as SQLite returns it: booleans are integers. */
export interface LocalPrefixRow {
  prefix_id: number;
  country_code: string;
  prefix: string;
  /** Composed by the backend and stored verbatim (RF-5). */
  blocked_number?: string;
}

export interface LocalPrefixMatch {
  prefixId: number;
  countryCode: string;
  blockedNumber: string;
}

/** Active rules for one country, served by the compound index. */
const SELECT_ACTIVE_FOR_COUNTRY =
  `SELECT prefix_id, country_code, prefix, blocked_number FROM ${LOCAL_BLOCKED_PREFIX_TABLE} ` +
  'WHERE country_code = ? AND is_active = 1';

/**
 * Returns the blocked rule that covers `callerNumber`, or null.
 *
 * Never throws: a database failure means "not blocked", because failing closed
 * here would silence every call the user receives.
 */
export async function findBlockedPrefix(
  db: SqliteExecutor,
  callerNumber: string,
): Promise<LocalPrefixMatch | null> {
  const resolved = resolveCountryFromNumber(callerNumber);
  if (!resolved) {
    // No calling code means no country, so no country's rules can apply.
    return null;
  }

  let rows: LocalPrefixRow[];
  try {
    rows = await db.getAllAsync<LocalPrefixRow>(SELECT_ACTIVE_FOR_COUNTRY, [
      resolved.countryCode,
    ]);
  } catch {
    return null;
  }

  for (const row of rows) {
    let blockedNumber: string;
    try {
      // Prefer the stored value so both platforms compare identical strings.
      blockedNumber = row.blocked_number ?? composeBlockedNumber(row.country_code, row.prefix);
    } catch {
      // An unsupported country cannot match; one bad row must not stop the rest
      // of the caller's rules from being evaluated.
      continue;
    }

    if (callerNumber.startsWith(blockedNumber)) {
      return {
        prefixId: row.prefix_id,
        countryCode: row.country_code,
        blockedNumber,
      };
    }
  }

  return null;
}