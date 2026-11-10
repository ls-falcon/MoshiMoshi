/**
 * Spec 015 RF-1 through RF-7, RF-23: the local allow/block list store.
 *
 * Every mutation runs in one transaction so a number can never be observed in
 * both lists, and the entry it left is reported to the caller (RF-7). The store
 * accepts only E.164 values: normalization belongs to the shared
 * `parseListNumber`, so the SQL layer never guesses at a format.
 */

import {
  MAX_PERSONAL_LIST_ENTRIES,
  isValidE164,
} from '@moshimoshi/shared';
import type { PersonalListEntry, PersonalListKind } from '@moshimoshi/shared';

import type { SqliteExecutor } from '../database/database';
import { getDatabase } from '../database/database';
import {
  LOCAL_BLACKLIST_TABLE,
  LOCAL_WHITELIST_TABLE,
} from '../database/schema';
import { openDeviceDatabase } from '../sync/local-prefix-store';

export type ListMutationFailure = 'DUPLICATE' | 'LIST_FULL' | 'NOT_FOUND';

export type ListMutationResult =
  | { ok: true; removedFrom: PersonalListKind | null }
  | { ok: false; reason: ListMutationFailure };

/**
 * Spec 015: a listed number plus the contact name stored on the device.
 *
 * The name is a display aid only. It never leaves the phone: the sync layer
 * reads `phoneNumber` and nothing else, and the backend only ever receives the
 * keyed hash.
 */
export interface LocalPersonalListEntry extends PersonalListEntry {
  displayName?: string;
}

export interface ContactNameUpdate {
  kind: PersonalListKind;
  phoneNumber: string;
  /** Empty clears the stored name. */
  displayName: string;
}

/** The port the screen depends on, so the native database is never needed in tests. */
export interface PersonalListStore {
  list(kind: PersonalListKind): Promise<LocalPersonalListEntry[]>;
  add(kind: PersonalListKind, phoneNumber: string): Promise<ListMutationResult>;
  update(
    kind: PersonalListKind,
    currentPhoneNumber: string,
    nextPhoneNumber: string,
  ): Promise<ListMutationResult>;
  remove(kind: PersonalListKind, phoneNumber: string): Promise<void>;
  applyDisplayNames(updates: readonly ContactNameUpdate[]): Promise<void>;
}

interface ListTable {
  table: string;
  dateColumn: string;
}

const TABLES: Readonly<Record<PersonalListKind, ListTable>> = Object.freeze({
  ALLOW: { table: LOCAL_WHITELIST_TABLE, dateColumn: 'created_at' },
  BLOCK: { table: LOCAL_BLACKLIST_TABLE, dateColumn: 'blocked_at' },
});

function opposite(kind: PersonalListKind): PersonalListKind {
  return kind === 'ALLOW' ? 'BLOCK' : 'ALLOW';
}

function assertE164(phoneNumber: string): void {
  if (!isValidE164(phoneNumber)) {
    throw new Error(`"${phoneNumber}" is not a strict E.164 number.`);
  }
}

async function hasEntry(
  db: SqliteExecutor,
  kind: PersonalListKind,
  phoneNumber: string,
): Promise<boolean> {
  const rows = await db.getAllAsync<{ found: number }>(
    `SELECT 1 AS found FROM ${TABLES[kind].table} WHERE phone_number = ? LIMIT 1`,
    [phoneNumber],
  );
  return rows.length > 0;
}

async function countEntries(
  db: SqliteExecutor,
  kind: PersonalListKind,
): Promise<number> {
  const rows = await db.getAllAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM ${TABLES[kind].table}`,
  );
  return Number(rows[0]?.count ?? 0);
}

async function removeFrom(
  db: SqliteExecutor,
  kind: PersonalListKind,
  phoneNumber: string,
): Promise<boolean> {
  if (!(await hasEntry(db, kind, phoneNumber))) {
    return false;
  }
  await db.runAsync(
    `DELETE FROM ${TABLES[kind].table} WHERE phone_number = ?`,
    [phoneNumber],
  );
  return true;
}

export async function listPersonalEntries(
  db: SqliteExecutor,
  kind: PersonalListKind,
): Promise<LocalPersonalListEntry[]> {
  const { table, dateColumn } = TABLES[kind];
  const rows = await db.getAllAsync<{
    phone_number: string;
    added_at: string;
    display_name: string | null;
  }>(
    `SELECT phone_number, ${dateColumn} AS added_at, display_name FROM ${table} ` +
      `ORDER BY ${dateColumn} DESC, phone_number ASC`,
  );

  return rows.map((row) => ({
    phoneNumber: row.phone_number,
    list: kind,
    addedAt: row.added_at,
    ...(row.display_name ? { displayName: row.display_name } : {}),
  }));
}

/**
 * Adds a number to `kind`, removing it from the other list when present.
 *
 * The duplicate check comes first so "already in this list" is reported as
 * such even when the list is also full; the cap then applies to the target list
 * only (RF-1, RF-6).
 */
export async function addPersonalEntry(
  db: SqliteExecutor,
  kind: PersonalListKind,
  phoneNumber: string,
  now: Date = new Date(),
): Promise<ListMutationResult> {
  assertE164(phoneNumber);

  let result: ListMutationResult = { ok: false, reason: 'NOT_FOUND' };
  await db.withTransactionAsync(async () => {
    if (await hasEntry(db, kind, phoneNumber)) {
      result = { ok: false, reason: 'DUPLICATE' };
      return;
    }
    if ((await countEntries(db, kind)) >= MAX_PERSONAL_LIST_ENTRIES) {
      result = { ok: false, reason: 'LIST_FULL' };
      return;
    }

    const other = opposite(kind);
    const removed = await removeFrom(db, other, phoneNumber);
    const { table, dateColumn } = TABLES[kind];
    await db.runAsync(
      `INSERT INTO ${table} (phone_number, ${dateColumn}) VALUES (?, ?)`,
      [phoneNumber, now.toISOString()],
    );

    result = { ok: true, removedFrom: removed ? other : null };
  });

  return result;
}

/**
 * Replaces the number of an existing entry, keeping the date it was added.
 *
 * Editing to a number already in the same list is a duplicate; editing to one in
 * the other list moves it, exactly like an addition (RF-3, RF-6, RF-7).
 */
export async function updatePersonalEntry(
  db: SqliteExecutor,
  kind: PersonalListKind,
  currentPhoneNumber: string,
  nextPhoneNumber: string,
): Promise<ListMutationResult> {
  assertE164(currentPhoneNumber);
  assertE164(nextPhoneNumber);

  let result: ListMutationResult = { ok: false, reason: 'NOT_FOUND' };
  await db.withTransactionAsync(async () => {
    if (!(await hasEntry(db, kind, currentPhoneNumber))) {
      result = { ok: false, reason: 'NOT_FOUND' };
      return;
    }
    if (
      nextPhoneNumber !== currentPhoneNumber &&
      (await hasEntry(db, kind, nextPhoneNumber))
    ) {
      result = { ok: false, reason: 'DUPLICATE' };
      return;
    }

    let removedFrom: PersonalListKind | null = null;
    if (nextPhoneNumber !== currentPhoneNumber) {
      const other = opposite(kind);
      const removed = await removeFrom(db, other, nextPhoneNumber);
      if (removed) {
        removedFrom = other;
      }
      await db.runAsync(
        `UPDATE ${TABLES[kind].table} SET phone_number = ?, display_name = NULL WHERE phone_number = ?`,
        [nextPhoneNumber, currentPhoneNumber],
      );
    }

    result = { ok: true, removedFrom };
  });

  return result;
}

export async function deletePersonalEntry(
  db: SqliteExecutor,
  kind: PersonalListKind,
  phoneNumber: string,
): Promise<void> {
  assertE164(phoneNumber);
  await db.runAsync(
    `DELETE FROM ${TABLES[kind].table} WHERE phone_number = ?`,
    [phoneNumber],
  );
}

async function deviceDatabase(): Promise<SqliteExecutor> {
  return getDatabase(openDeviceDatabase);
}

/**
 * Spec 023 RF-1: whether a number is in the device's allow list.
 *
 * The rating is offered from the detail screen only for a number the user has
 * not already declared safe, and that list never leaves the phone (AGENTS.md
 * §2.2), so the question is answered here rather than asked of the API.
 */
export async function isLocallyWhitelisted(phoneNumber: string): Promise<boolean> {
  return hasEntry(await deviceDatabase(), 'ALLOW', phoneNumber);
}

export async function applyContactNames(
  db: SqliteExecutor,
  updates: readonly ContactNameUpdate[],
): Promise<void> {
  if (updates.length === 0) {
    return;
  }

  await db.withTransactionAsync(async () => {
    for (const update of updates) {
      await db.runAsync(
        `UPDATE ${TABLES[update.kind].table} SET display_name = ? WHERE phone_number = ?`,
        [update.displayName.length > 0 ? update.displayName : null, update.phoneNumber],
      );
    }
  });
}

export const localPersonalListStore: PersonalListStore = {
  list: async (kind) => listPersonalEntries(await deviceDatabase(), kind),
  add: async (kind, phoneNumber) =>
    addPersonalEntry(await deviceDatabase(), kind, phoneNumber),
  update: async (kind, currentPhoneNumber, nextPhoneNumber) =>
    updatePersonalEntry(
      await deviceDatabase(),
      kind,
      currentPhoneNumber,
      nextPhoneNumber,
    ),
  remove: async (kind, phoneNumber) =>
    deletePersonalEntry(await deviceDatabase(), kind, phoneNumber),
  applyDisplayNames: async (updates) =>
    applyContactNames(await deviceDatabase(), updates),
};
