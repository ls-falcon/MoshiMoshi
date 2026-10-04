import * as SQLite from 'expo-sqlite';

import { getDatabase } from '../database/database';
import type { SqliteExecutor } from '../database/database';
import type { CallHistoryPrefix } from './prefix-sync.service';
import { writeBlockedPrefixes } from './prefix-sync.service';

/**
 * Spec 007 RF-14: persists the prefix rule set to local SQLite.
 *
 * Declared as a narrow port so the screen can be tested without a real database
 * while the production default still writes through `expo-sqlite`. The signature
 * takes the **already-known** rule set rather than fetching it, so a mutation
 * does not pay for a second network round trip: the screen has just re-read the
 * list from the API and can hand it straight over.
 */
export type PersistPrefixes = (prefixes: readonly CallHistoryPrefix[]) => Promise<void>;

const DATABASE_NAME = 'moshimoshi.db';

/** Opens the device database. Injectable so tests need no native module. */
export type SqliteOpener = () => Promise<SqliteExecutor>;

export const openDeviceDatabase: SqliteOpener = () =>
  SQLite.openDatabaseAsync(DATABASE_NAME) as unknown as Promise<SqliteExecutor>;

/**
 * Production implementation: write the given rules to the device database.
 *
 * Failures propagate. The caller (`BlockedPrefixesScreen.refresh`) is the single
 * place that decides a local write is best effort, which keeps the policy in one
 * spot instead of spread across every implementation.
 */
export const persistPrefixesLocally: PersistPrefixes = async (prefixes) => {
  const db = await getDatabase(openDeviceDatabase);
  await writeBlockedPrefixes(db, prefixes);
};