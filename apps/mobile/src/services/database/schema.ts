/**
 * The device-side SQLite schema: the raw personal lists, the prefix rules, the
 * unacknowledged list changes, the temporary exception and the availability
 * profile.
 *
 * The device **stores and edits** the lists here; it does not evaluate them at
 * call time. The backend holds a keyed HMAC membership for each number and is the
 * only filter at signalling (AGENTS.md §2.2, §11.12). The local tables exist so
 * the user can manage the lists, so an edit survives an offline period, and so
 * the keyed delta can be derived on the device without ever uploading a raw
 * number.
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

/** Compound index serving the prefix screen's country-scoped listing. */
export const LOCAL_PREFIX_INDEX = 'idx_local_prefix';

/** Serves the `is_active` predicate the prefix screen lists by. */
export const LOCAL_ACTIVE_INDEX = 'idx_local_prefix_active';

/** Equality lookups by number for list management and keyed-delta derivation. */
export const LOCAL_WHITELIST_NUMBER_INDEX = 'idx_local_whitelist_number';
export const LOCAL_BLACKLIST_NUMBER_INDEX = 'idx_local_blacklist_number';

/** Draining reads one user's rows in insertion order. */
export const PENDING_LIST_SYNC_INDEX = 'idx_pending_list_sync_user';

/**
 * Spec 020 RF-8, RF-9: the locally mirrored exception window.
 *
 * One row at most: the device owns the timer and the screen, writes the row the
 * moment the user activates, and deletes it at expiry or cancel. The carrier
 * relaxes routing only after the mirror to the API succeeds; while the row is
 * unsynced, the screen shows the pending state. The row also carries the snapshot
 * so the device can restore what it displays without a network round trip.
 */
export const LOCAL_FILTER_EXCEPTION_TABLE = 'LOCAL_FILTER_EXCEPTION';

/** Serves the expiry check the exception screen runs while it is open. */
export const LOCAL_EXCEPTION_EXPIRY_INDEX = 'idx_local_exception_expiry';

/**
 * Spec 022 RF-13: the profile the device is showing, so a selection made offline
 * survives a restart and can be mirrored when connectivity returns.
 *
 * One row at most. `synced_at` is the mirror bookkeeping: null means the cloud is
 * not applying this profile yet. Routing follows the backend copy, not this row.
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
      'created_at TEXT NOT NULL, ' +
      'display_name TEXT' +
      ')',
    `CREATE INDEX IF NOT EXISTS ${LOCAL_WHITELIST_NUMBER_INDEX} ` +
      `ON ${LOCAL_WHITELIST_TABLE} (phone_number)`,
  ]),
  [LOCAL_BLACKLIST_TABLE]: Object.freeze([
    `CREATE TABLE IF NOT EXISTS ${LOCAL_BLACKLIST_TABLE} (` +
      'block_id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
      'phone_number TEXT NOT NULL UNIQUE, ' +
      "block_reason TEXT NOT NULL DEFAULT 'USER', " +
      'blocked_at TEXT NOT NULL, ' +
      'display_name TEXT' +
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