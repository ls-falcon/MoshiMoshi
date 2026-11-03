import { LOCAL_BLOCKED_PREFIX_TABLE } from '../database/schema';
import type { SqliteExecutor } from '../database/database';

/**
 * A prefix rule as the backend returns it and the device stores it.
 *
 * `blockedNumber` is the composed `+{callingCode}{prefix}` string, deliberately
 * carried over from the API rather than recomputed on the phone. Both sides then
 * compare against byte-identical strings, which is what stops the device and the
 * network from reaching opposite verdicts on the same number (RF-5).
 */
export interface CallHistoryPrefix {
  prefixId: number;
  countryCode: string;
  prefix: string;
  blockedNumber: string;
  isDefault: boolean;
}

/**
 * Spec 007 RF-13, RF-14: mirror the backend blocklist into local SQLite.
 *
 * ## Why a wholesale replace rather than a merge
 *
 * The backend is the authority for the rule set, and a merge cannot express a
 * deletion: the device would keep a prefix the user removed in the app, and that
 * stale rule would keep blocking a range the user believes is open. Deleting the
 * local rows first inside one transaction means the device is either the old set
 * or the new set, never a mixture.
 *
 * ## Why the fetch happens before the transaction opens
 *
 * The remote call is outside the transaction on purpose. Holding a SQLite write
 * lock open across a network round trip would block the local filter for the
 * duration of the request, and the filter sits on the incoming-call path where
 * RF-18 allows 5 ms. If the fetch fails, nothing has been touched, so an offline
 * device keeps working from its last good set.
 */

/** Signature of the API call, injected so tests need no HTTP double. */
export type FetchPrefixes = () => Promise<CallHistoryPrefix[]>;

const DELETE_ALL = `DELETE FROM ${LOCAL_BLOCKED_PREFIX_TABLE}`;

const INSERT_ONE =
  `INSERT INTO ${LOCAL_BLOCKED_PREFIX_TABLE} ` +
  '(prefix_id, country_code, prefix, is_default, is_active, blocked_number) ' +
  'VALUES (?, ?, ?, ?, 1, ?)';

/**
 * Writes the complete rule set into local SQLite, atomically.
 *
 * Split out from {@link syncBlockedPrefixes} so a caller that *already* holds the
 * authoritative list can persist it without a second network round trip (RF-14).
 * The prefix screen is exactly that case: after a successful add or delete it
 * re-reads the list from the API and already has the answer.
 *
 * The replace-in-one-transaction rule from RF-14 applies here for the same
 * reason it does in a full sync: a partial merge cannot express a deletion, and a
 * stale rule would keep blocking a range the user believes is open.
 */
export async function writeBlockedPrefixes(
  db: SqliteExecutor,
  prefixes: readonly CallHistoryPrefix[],
): Promise<number> {
  let written = 0;
  await db.withTransactionAsync(async () => {
    await db.runAsync(DELETE_ALL);

    for (const entry of prefixes) {
      await db.runAsync(INSERT_ONE, [
        entry.prefixId,
        entry.countryCode,
        entry.prefix,
        entry.isDefault ? 1 : 0,
        entry.blockedNumber,
      ]);
    }

    written = prefixes.length;
  });

  return written;
}

export async function syncBlockedPrefixes(
  db: SqliteExecutor,
  fetchPrefixes: FetchPrefixes,
): Promise<number> {
  // Outside the transaction: never hold a write lock across the network.
  const prefixes = await fetchPrefixes();

  return writeBlockedPrefixes(db, prefixes);
}