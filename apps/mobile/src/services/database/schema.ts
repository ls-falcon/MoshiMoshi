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

/** Spec 015: the user's allow/block lists live on the device only (RF-11). */
export const LOCAL_WHITELIST_TABLE = 'LOCAL_WHITELIST';
export const LOCAL_BLACKLIST_TABLE = 'LOCAL_BLACKLIST';

/**
 * Spec 015 RF-13: local outbox of list changes not yet acknowledged by the API.
 *
 * A list edit must survive an offline period (and an app restart) and still reach
 * signaling within five seconds of connectivity returning, so the pending delta
 * is persisted beside the list rather than kept in memory. The rows contain
 * phone numbers, which is allowed: this is the device's own database.
 */
export const PENDING_LIST_SYNC_TABLE = 'PENDING_LIST_SYNC';

/** Compound index serving the filter's country-scoped lookup (RF-19). */
export const LOCAL_PREFIX_INDEX = 'idx_local_prefix';

/** Serves the `is_active` predicate the filter applies alongside country. */
export const LOCAL_ACTIVE_INDEX = 'idx_local_prefix_active';

/** Equality lookups by number, the path the local filter takes (Spec 015 RF-23). */
export const LOCAL_WHITELIST_NUMBER_INDEX = 'idx_local_whitelist_number';
export const LOCAL_BLACKLIST_NUMBER_INDEX = 'idx_local_blacklist_number';

/** Draining reads one user's rows in insertion order. */
export const PENDING_LIST_SYNC_INDEX = 'idx_pending_list_sync_user';

/**
 * Spec 020 RF-8, RF-9: the locally mirrored exception window.
 *
 * One row at most: the device owns the timer, writes the row the moment the user
 * activates, and deletes it at expiry or cancel. It carries both the relaxed
 * values and the snapshot of the normal configuration, so the device can evaluate
 * and later restore with no network at all.
 */
export const LOCAL_FILTER_EXCEPTION_TABLE = 'LOCAL_FILTER_EXCEPTION';

/** Serves the expiry check the engine runs on every call. */
export const LOCAL_EXCEPTION_EXPIRY_INDEX = 'idx_local_exception_expiry';

/**
 * Spec 022 RF-13: the profile the device is enforcing, so a selection made offline
 * survives a restart and can be mirrored when connectivity returns.
 *
 * One row at most. `synced_at` is the mirror bookkeeping: null means the cloud is
 * not applying this profile yet.
 */
export const LOCAL_AVAILABILITY_PROFILE_TABLE = 'LOCAL_AVAILABILITY_PROFILE';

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
  [LOCAL_WHITELIST_TABLE]: Object.freeze([
    `CREATE TABLE IF NOT EXISTS ${LOCAL_WHITELIST_TABLE} (` +
      'whitelist_id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
      'phone_number TEXT NOT NULL UNIQUE, ' +
      'created_at TEXT NOT NULL' +
      ')',
    `CREATE INDEX IF NOT EXISTS ${LOCAL_WHITELIST_NUMBER_INDEX} ` +
      `ON ${LOCAL_WHITELIST_TABLE} (phone_number)`,
  ]),
  [LOCAL_BLACKLIST_TABLE]: Object.freeze([
    `CREATE TABLE IF NOT EXISTS ${LOCAL_BLACKLIST_TABLE} (` +
      'block_id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
      'phone_number TEXT NOT NULL UNIQUE, ' +
      "block_reason TEXT NOT NULL DEFAULT 'USER', " +
      'blocked_at TEXT NOT NULL' +
      ')',
    `CREATE INDEX IF NOT EXISTS ${LOCAL_BLACKLIST_NUMBER_INDEX} ` +
      `ON ${LOCAL_BLACKLIST_TABLE} (phone_number)`,
  ]),
  [PENDING_LIST_SYNC_TABLE]: Object.freeze([
    `CREATE TABLE IF NOT EXISTS ${PENDING_LIST_SYNC_TABLE} (` +
      'pending_id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
      'user_id INTEGER NOT NULL, ' +
      'phone_number TEXT NOT NULL, ' +
      'list_type TEXT NOT NULL, ' +
      "action TEXT NOT NULL CHECK (action IN ('ADD', 'REMOVE')), " +
      'created_at TEXT NOT NULL' +
      ')',
    `CREATE INDEX IF NOT EXISTS ${PENDING_LIST_SYNC_INDEX} ` +
      `ON ${PENDING_LIST_SYNC_TABLE} (user_id, pending_id)`,
  ]),
  [LOCAL_FILTER_EXCEPTION_TABLE]: Object.freeze([
    `CREATE TABLE IF NOT EXISTS ${LOCAL_FILTER_EXCEPTION_TABLE} (` +
      'exception_id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
      "profile_status_effective TEXT NOT NULL DEFAULT 'AVAILABLE', " +
      'silence_filter_effective INTEGER NOT NULL DEFAULT 0, ' +
      "exception_mode TEXT NOT NULL CHECK (exception_mode IN ('DIRECT_RING', 'BASIC_SCREENING')), " +
      'profile_status_before TEXT NOT NULL, ' +
      'silence_filter_before INTEGER NOT NULL, ' +
      'exception_started_at TEXT NOT NULL, ' +
      'exception_expires_at TEXT NOT NULL, ' +
      'synced_at TEXT' +
      ')',
    `CREATE INDEX IF NOT EXISTS ${LOCAL_EXCEPTION_EXPIRY_INDEX} ` +
      `ON ${LOCAL_FILTER_EXCEPTION_TABLE} (exception_expires_at)`,
  ]),
  [LOCAL_AVAILABILITY_PROFILE_TABLE]: Object.freeze([
    `CREATE TABLE IF NOT EXISTS ${LOCAL_AVAILABILITY_PROFILE_TABLE} (` +
      'profile_id INTEGER PRIMARY KEY CHECK (profile_id = 1), ' +
      "profile TEXT NOT NULL CHECK (profile IN ('AVAILABLE', 'BUSY', 'STRICT')), " +
      'synced_at TEXT' +
      ')',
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