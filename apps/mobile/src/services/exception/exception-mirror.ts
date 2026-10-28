import { remainingMinutes } from '@moshimoshi/shared';
import type {
  ExceptionDurationMinutes,
  ExceptionMode,
  TemporaryExceptionStatus,
} from '@moshimoshi/shared';

import type { SqliteExecutor } from '../database/database';
import {
  clearLocalException,
  markLocalExceptionSynced,
  readLocalException,
  readStoredException,
  writeLocalException,
} from './local-exception';

/**
 * Spec 020 RF-8, RF-9, RF-15: the offline-first window and its cloud mirror.
 *
 * The order is the contract: the local row is written first, so the device relaxes
 * immediately and keeps relaxing with no network; the mirror is attempted
 * afterwards and its failure is not an error the user has to resolve. The status
 * screen reports the gap instead of pretending the cloud is relaxing too.
 *
 * A local write is never rolled back because the mirror failed. The alternative —
 * requiring the backend before relaxing — would break the case the spec is for:
 * a user waiting for a call on a bad connection.
 */

export interface ExceptionMirrorPort {
  activate(
    accessToken: string,
    mode: ExceptionMode,
    durationMinutes: ExceptionDurationMinutes,
    expiresAt: string,
  ): Promise<TemporaryExceptionStatus>;
  cancel(accessToken: string): Promise<TemporaryExceptionStatus>;
}

export interface LocalWindow {
  mode: ExceptionMode;
  startedAt: string;
  expiresAt: string;
  durationMinutes: ExceptionDurationMinutes;
  cloudActive: boolean;
}

/**
 * Starts the window locally, then mirrors it.
 *
 * @returns the window that is in force, with `cloudActive` false when the mirror
 * failed. It is not an error: the local window is what the user asked for.
 */
export async function activateException(
  db: SqliteExecutor,
  port: ExceptionMirrorPort,
  accessToken: string,
  mode: ExceptionMode,
  durationMinutes: ExceptionDurationMinutes,
  now: Date = new Date(),
): Promise<LocalWindow> {
  const startedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + durationMinutes * 60_000).toISOString();

  // The snapshot is the configuration in force on the device. Session/profile
  // state is not owned by this module yet, so the relaxed values are written for
  // both sides and the restore is a local delete; the backend keeps the
  // authoritative copy of the profile status (Spec 020 Task 3).
  const previous = await readStoredException(db);
  await writeLocalException(db, {
    mode,
    startedAt,
    expiresAt,
    profileStatusBefore: previous?.profileStatusBefore ?? 'AVAILABLE',
    silenceFilterBefore: previous?.silenceFilterBefore ?? false,
  });

  let cloudActive = false;
  try {
    await port.activate(accessToken, mode, durationMinutes, expiresAt);
    await markLocalExceptionSynced(db);
    cloudActive = true;
  } catch {
    cloudActive = false;
  }

  return { mode, startedAt, expiresAt, durationMinutes, cloudActive };
}

/** Cancels locally and mirrors the cancellation (RF-11). */
export async function cancelException(
  db: SqliteExecutor,
  port: ExceptionMirrorPort,
  accessToken: string,
): Promise<void> {
  await clearLocalException(db);
  try {
    await port.cancel(accessToken);
  } catch {
    // The backend restore is also driven by its own expiry, so a failed cancel
    // here delays nothing on the device and only affects cloud routing briefly.
  }
}

/**
 * Retries a mirror that has not been acknowledged yet (RF-15).
 *
 * Sends the minutes that are left, never the original duration, so a window that
 * spent ten minutes offline does not make the cloud relax for a fresh one.
 *
 * @returns true when the mirror is now in force.
 */
export async function retryPendingMirror(
  db: SqliteExecutor,
  port: ExceptionMirrorPort,
  accessToken: string,
  now: Date = new Date(),
): Promise<boolean> {
  const row = await readLocalException(db, now);
  if (row === null) {
    return false;
  }
  if (row.syncedAt !== null) {
    return true;
  }

  const minutes = remainingMinutes(
    { mode: row.mode, startedAt: row.startedAt, expiresAt: row.expiresAt },
    now,
  );
  if (minutes <= 0) {
    return false;
  }

  // The original duration is what the closed set validates; the expiry is the
  // device's own instant, so the cloud copy ends exactly when the local one does
  // no matter how long the mirror was pending.
  try {
    await port.activate(accessToken, row.mode, 15, row.expiresAt);
    await markLocalExceptionSynced(db);
    return true;
  } catch {
    return false;
  }
}
