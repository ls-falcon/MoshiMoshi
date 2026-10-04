/**
 * Spec 007 RF-13: the device-side schema for the prefix blocklist.
 *
 * The device keeps its own copy so it can evaluate an incoming number with no
 * network at all (RF-18), which is the offline half of the two-layer design in
 * AGENTS.md §11.12. Constitution §1 forbids uploading *contact lists and personal
 * blacklists* to the cloud, and a prefix blocklist is neither: it is a
 * country plus a run of leading digits, not a list of people. The backend copy
 * exists because the carrier leg is decided server-side, and both sides must
 * agree, so the evaluation logic lives in `@moshimoshi/shared` and both call it.
 *
 * Every statement is idempotent so opening an already-migrated database is a
 * no-op rather than an error, which is what lets the app open the database on
 * every cold start without tracking a schema version.
 */

export const LOCAL_BLOCKED_PREFIX_TABLE = 'LOCAL_BLOCKED_PREFIX';

/** Compound index serving the filter's country-scoped lookup (RF-19). */
export const LOCAL_PREFIX_INDEX = 'idx_local_prefix';

/** Serves the `is_active` predicate the filter applies alongside country. */
export const LOCAL_ACTIVE_INDEX = 'idx_local_prefix_active';

const STATEMENTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  [LOCAL_BLOCKED_PREFIX_TABLE]: Object.freeze([
    `CREATE TABLE IF NOT EXISTS ${LOCAL_BLOCKED_PREFIX_TABLE} (` +
      'prefix_id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
      'country_code TEXT NOT NULL, ' +
      'prefix TEXT NOT NULL, ' +
      'is_default INTEGER NOT NULL DEFAULT 0, ' +
      'is_active INTEGER NOT NULL DEFAULT 1, ' +
      // The composed `+{callingCode}{prefix}` the backend computed, stored
      // verbatim so the device compares against the identical string the network
      // leg used rather than recomputing it (RF-5). Without this, a change to
      // the shared calling-code table would silently change only one side.
      'blocked_number TEXT NOT NULL' +
      ')',
    `CREATE UNIQUE INDEX IF NOT EXISTS ${LOCAL_BLOCKED_PREFIX_TABLE}_unique ` +
      `ON ${LOCAL_BLOCKED_PREFIX_TABLE} (country_code, prefix)`,
    `CREATE INDEX IF NOT EXISTS ${LOCAL_PREFIX_INDEX} ` +
      `ON ${LOCAL_BLOCKED_PREFIX_TABLE} (country_code, prefix)`,
    `CREATE INDEX IF NOT EXISTS ${LOCAL_ACTIVE_INDEX} ` +
      `ON ${LOCAL_BLOCKED_PREFIX_TABLE} (country_code, is_active)`,
  ]),
});

/**
 * The statements that create `table`, or an empty list for a table this module
 * does not own.
 */
export function createSchemaStatements(table: string = LOCAL_BLOCKED_PREFIX_TABLE): string[] {
  return [...(STATEMENTS[table] ?? [])];
}

/** Every statement this module owns, for a full migration pass. */
export function allSchemaStatements(): string[] {
  return Object.values(STATEMENTS).flatMap((statements) => [...statements]);
}