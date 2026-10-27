import type { SqliteExecutor } from '../database/database';
import { LOCAL_BLACKLIST_TABLE, LOCAL_WHITELIST_TABLE } from '../database/schema';

/**
 * Spec 015 RF-23, RF-24: the offline personal-list engine.
 *
 * The whitelist is consulted first and wins outright, so a whitelisted number
 * still rings even when a blocked prefix covers it (RF-14, RF-18). Both lookups
 * are a single indexed equality on `phone_number` — the explicit indexes exist
 * for exactly this — which keeps the decision inside the 5 ms budget.
 *
 * There is no plaintext comparison beyond the E.164 string the caller already
 * normalised: entries are stored in the same canonical form, so equality is
 * exact and a malformed entry can never match by accident.
 */

/** A list verdict, or null when the number appears in neither list. */
export type PersonalListVerdict = 'ALLOW' | 'BLOCK' | null;

/** One indexed equality lookup; `LIMIT 1` stops at the first row. */
function selectMember(table: string): string {
  return `SELECT 1 AS present FROM ${table} WHERE phone_number = ? LIMIT 1`;
}

/**
 * Returns the verdict for `number`, or null when it is in neither list.
 *
 * Never throws: a database failure means "no list verdict", because failing
 * closed here would silence every call the user receives.
 */
export async function findPersonalListVerdict(
  db: SqliteExecutor,
  number: string,
): Promise<PersonalListVerdict> {
  try {
    const allowed = await db.getAllAsync<{ present: number }>(
      selectMember(LOCAL_WHITELIST_TABLE),
      [number],
    );
    if (allowed.length > 0) {
      return 'ALLOW';
    }

    const blocked = await db.getAllAsync<{ present: number }>(
      selectMember(LOCAL_BLACKLIST_TABLE),
      [number],
    );
    if (blocked.length > 0) {
      return 'BLOCK';
    }
  } catch {
    return null;
  }

  return null;
}
