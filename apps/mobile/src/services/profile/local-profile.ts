import { isAvailabilityProfile } from '@moshimoshi/shared';
import type { AvailabilityProfile } from '@moshimoshi/shared';

import type { SqliteExecutor } from '../database/database';
import { LOCAL_AVAILABILITY_PROFILE_TABLE } from '../database/schema';

/**
 * Spec 022 RF-10, RF-13: the profile the device is enforcing.
 *
 * The screen writes the local row first, then mirrors it to the backend. A failed
 * mirror is not an error the user has to resolve: the selection survives a restart,
 * the screen says the cloud copy is not in force yet, and the retry runs when the
 * app comes back to the foreground.
 *
 * Strictly speaking the cloud is what routes calls today, so the local row is the
 * device's record and the source for the future local engine (Spec 022 RF-2/RF-5).
 */

export interface LocalProfile {
  profile: AvailabilityProfile;
  /** Null until the backend accepted this selection. */
  syncedAt: string | null;
}

interface StoredRow {
  profile: string;
  synced_at: string | null;
}

const SELECT_PROFILE = `SELECT profile, synced_at FROM ${LOCAL_AVAILABILITY_PROFILE_TABLE} LIMIT 1`;

/** The stored profile, defaulting to AVAILABLE when nothing was ever saved. */
export async function readLocalProfile(db: SqliteExecutor): Promise<LocalProfile> {
  try {
    const rows = await db.getAllAsync<StoredRow>(SELECT_PROFILE);
    const row = rows[0];
    return {
      profile: isAvailabilityProfile(row?.profile) ? row.profile : 'AVAILABLE',
      syncedAt: row?.synced_at ?? null,
    };
  } catch {
    return { profile: 'AVAILABLE', syncedAt: null };
  }
}

/** Replaces the stored profile, clearing the mirror mark until it is confirmed. */
export async function writeLocalProfile(
  db: SqliteExecutor,
  profile: AvailabilityProfile,
  syncedAt: string | null = null,
): Promise<void> {
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM ${LOCAL_AVAILABILITY_PROFILE_TABLE}`);
    await db.runAsync(
      `INSERT INTO ${LOCAL_AVAILABILITY_PROFILE_TABLE} (profile_id, profile, synced_at) ` +
        'VALUES (1, ?, ?)',
      [profile, syncedAt],
    );
  });
}

/** Records that the backend accepted this profile (RF-12). */
export async function markLocalProfileSynced(
  db: SqliteExecutor,
  syncedAt: Date = new Date(),
): Promise<void> {
  await db.runAsync(`UPDATE ${LOCAL_AVAILABILITY_PROFILE_TABLE} SET synced_at = ?`, [
    syncedAt.toISOString(),
  ]);
}

/** The port the screen and the retry use, so the API client stays swappable. */
export interface ProfileMirrorPort {
  save(accessToken: string, profile: AvailabilityProfile): Promise<AvailabilityProfile>;
}

/**
 * Persists locally and mirrors to the backend.
 *
 * @returns true when the cloud is now applying the profile.
 */
export async function saveProfileEverywhere(
  db: SqliteExecutor,
  port: ProfileMirrorPort,
  accessToken: string,
  profile: AvailabilityProfile,
  now: Date = new Date(),
): Promise<boolean> {
  await writeLocalProfile(db, profile);
  try {
    await port.save(accessToken, profile);
    await markLocalProfileSynced(db, now);
    return true;
  } catch {
    return false;
  }
}

/**
 * Retries a selection that never reached the backend (RF-13).
 *
 * @returns true when the cloud is applying the stored profile.
 */
export async function retryPendingProfileMirror(
  db: SqliteExecutor,
  port: ProfileMirrorPort,
  accessToken: string,
  now: Date = new Date(),
): Promise<boolean> {
  const local = await readLocalProfile(db);
  if (local.syncedAt !== null) {
    return true;
  }

  try {
    await port.save(accessToken, local.profile);
    await markLocalProfileSynced(db, now);
    return true;
  } catch {
    return false;
  }
}
