import type { SqliteExecutor } from '../database/database';
import { LOCAL_AVAILABILITY_PROFILE_TABLE } from '../database/schema';
import {
  readLocalProfile,
  retryPendingProfileMirror,
  saveProfileEverywhere,
  type ProfileMirrorPort,
} from './local-profile';

const TOKEN = 'access-token';

/** One-row double of `LOCAL_AVAILABILITY_PROFILE`, recognised by statement shape. */
function fakeDb() {
  let row: { profile: string; synced_at: string | null } | null = null;

  const db: SqliteExecutor = {
    execAsync: async () => undefined,
    withTransactionAsync: async (fn: () => Promise<void>) => {
      await fn();
    },
    runAsync: async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith('DELETE')) {
        row = null;
        return;
      }
      if (sql.startsWith('INSERT')) {
        row = { profile: params[0] as string, synced_at: params[1] as string | null };
        return;
      }
      if (sql.startsWith('UPDATE') && row !== null) {
        row.synced_at = params[0] as string;
      }
    },
    getAllAsync: async <T,>() => (row === null ? [] : [row as T]),
  };

  return { db, row: () => row, table: LOCAL_AVAILABILITY_PROFILE_TABLE };
}

function harness(options: { failSave?: boolean } = {}) {
  const { db, row } = fakeDb();
  const port: ProfileMirrorPort = {
    save: jest.fn(async (_token: string, profile: never) => {
      if (options.failSave) {
        throw new Error('offline');
      }
      return profile;
    }),
  };
  return { db, row, port };
}

describe('local profile (Spec 022 RF-10, RF-13)', () => {
  it('defaults to AVAILABLE when nothing was ever stored', async () => {
    const { db } = harness();

    await expect(readLocalProfile(db)).resolves.toEqual({
      profile: 'AVAILABLE',
      syncedAt: null,
    });
  });

  it('stores the selection before mirroring it', async () => {
    const { db, row, port } = harness();

    const cloudActive = await saveProfileEverywhere(db, port, TOKEN, 'STRICT');

    expect(cloudActive).toBe(true);
    expect(row()?.profile).toBe('STRICT');
    expect(row()?.synced_at).not.toBeNull();
    expect(port.save).toHaveBeenCalledWith(TOKEN, 'STRICT');
  });

  it('keeps the local selection when the mirror fails', async () => {
    const { db, row } = harness({ failSave: true });
    const port: ProfileMirrorPort = { save: jest.fn().mockRejectedValue(new Error('offline')) };

    const cloudActive = await saveProfileEverywhere(db, port, TOKEN, 'BUSY');

    expect(cloudActive).toBe(false);
    expect(row()?.profile).toBe('BUSY');
    expect(row()?.synced_at).toBeNull();
  });

  it('retries a pending mirror and marks it once the backend accepts', async () => {
    const { db, row, port } = harness();
    const failing: ProfileMirrorPort = {
      save: jest.fn().mockRejectedValueOnce(new Error('offline')),
    };

    await saveProfileEverywhere(db, failing, TOKEN, 'STRICT');
    expect(row()?.synced_at).toBeNull();

    const synced = await retryPendingProfileMirror(db, port, TOKEN);

    expect(synced).toBe(true);
    expect(port.save).toHaveBeenCalledWith(TOKEN, 'STRICT');
    expect(row()?.synced_at).not.toBeNull();
  });

  it('does not re-send an already mirrored profile', async () => {
    const { db, port } = harness();
    await saveProfileEverywhere(db, port, TOKEN, 'BUSY');
    (port.save as jest.Mock).mockClear();

    const synced = await retryPendingProfileMirror(db, port, TOKEN);

    expect(synced).toBe(true);
    expect(port.save).not.toHaveBeenCalled();
  });
});
