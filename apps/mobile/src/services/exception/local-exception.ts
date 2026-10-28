import type { ExceptionMode, TemporaryException } from '@moshimoshi/shared';
import { isExceptionActive } from '@moshimoshi/shared';

import type { SqliteExecutor } from '../database/database';
import { LOCAL_FILTER_EXCEPTION_TABLE } from '../database/schema';

/**
 * Spec 020 RF-8, RF-9: the device's own copy of the exception window.
 *
 * The device owns the timer, so this row — not the backend — is what relaxes an
 * incoming call when there is no coverage. It is written the moment the user
 * activates and deleted at expiry or cancel, and it is one row at most: a second
 * activation replaces it.
 *
 * `synced_at` is the mirror bookkeeping, not part of the window: null means the
 * backend has not accepted this window yet, which is what the status screen
 * reports as "cloud relaxation pending" (RF-15).
 */

export interface LocalExceptionRow {
  mode: ExceptionMode;
  startedAt: string;
  expiresAt: string;
  /** Snapshot of the configuration the window overrode, for the local restore. */
  profileStatusBefore: string;
  silenceFilterBefore: boolean;
  /** Null until the backend accepted the mirror. */
  syncedAt: string | null;
}

interface StoredRow {
  exception_mode: string;
  exception_started_at: string;
  exception_expires_at: string;
  profile_status_before: string;
  silence_filter_before: number;
  synced_at: string | null;
}

const SELECT_ACTIVE =
  `SELECT exception_mode, exception_started_at, exception_expires_at, ` +
  `profile_status_before, silence_filter_before, synced_at ` +
  `FROM ${LOCAL_FILTER_EXCEPTION_TABLE} LIMIT 1`;

/**
 * The window in force at `now`, or null.
 *
 * The expiry comparison happens here, with the device clock, so an expired row
 * that has not been cleaned up yet can never relax a call. A database failure is
 * reported as "no exception": failing closed would silence calls, and the normal
 * filter is the safe default.
 */
export async function readLocalException(
  db: SqliteExecutor,
  now: Date = new Date(),
): Promise<LocalExceptionRow | null> {
  try {
    const rows = await db.getAllAsync<StoredRow>(SELECT_ACTIVE);
    const row = rows[0];
    if (!row) {
      return null;
    }

    const exception: TemporaryException = {
      mode: row.exception_mode as ExceptionMode,
      startedAt: row.exception_started_at,
      expiresAt: row.exception_expires_at,
    };
    if (!isExceptionActive(exception, now)) {
      return null;
    }

    return {
      ...exception,
      profileStatusBefore: row.profile_status_before,
      silenceFilterBefore: row.silence_filter_before === 1,
      syncedAt: row.synced_at,
    };
  } catch {
    return null;
  }
}

/** The raw row, expired or not, for the restore path and the status screen. */
export async function readStoredException(db: SqliteExecutor): Promise<LocalExceptionRow | null> {
  try {
    const rows = await db.getAllAsync<StoredRow>(SELECT_ACTIVE);
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      mode: row.exception_mode as ExceptionMode,
      startedAt: row.exception_started_at,
      expiresAt: row.exception_expires_at,
      profileStatusBefore: row.profile_status_before,
      silenceFilterBefore: row.silence_filter_before === 1,
      syncedAt: row.synced_at,
    };
  } catch {
    return null;
  }
}

/**
 * Replaces the window. Written locally before the mirror is attempted, so an
 * offline activation still relaxes the device (RF-9, RF-15).
 */
export async function writeLocalException(
  db: SqliteExecutor,
  row: Omit<LocalExceptionRow, 'syncedAt'> & { syncedAt?: string | null },
): Promise<void> {
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM ${LOCAL_FILTER_EXCEPTION_TABLE}`);
    await db.runAsync(
      `INSERT INTO ${LOCAL_FILTER_EXCEPTION_TABLE} (` +
        'profile_status_effective, silence_filter_effective, exception_mode, ' +
        'profile_status_before, silence_filter_before, exception_started_at, ' +
        'exception_expires_at, synced_at' +
        ') VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [
        'AVAILABLE',
        0,
        row.mode,
        row.profileStatusBefore,
        row.silenceFilterBefore ? 1 : 0,
        row.startedAt,
        row.expiresAt,
        row.syncedAt ?? null,
      ],
    );
  });
}

/** Records that the backend accepted this window (RF-15). */
export async function markLocalExceptionSynced(
  db: SqliteExecutor,
  syncedAt: Date = new Date(),
): Promise<void> {
  await db.runAsync(
    `UPDATE ${LOCAL_FILTER_EXCEPTION_TABLE} SET synced_at = ?`,
    [syncedAt.toISOString()],
  );
}

/** Deletes the window at expiry or cancel (RF-10, RF-11, RF-12). */
export async function clearLocalException(db: SqliteExecutor): Promise<void> {
  await db.runAsync(`DELETE FROM ${LOCAL_FILTER_EXCEPTION_TABLE}`);
}
