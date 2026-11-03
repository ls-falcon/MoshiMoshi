import type { TemporaryExceptionStatus } from '@moshimoshi/shared';

import type { SqliteExecutor } from '../database/database';
import {
  activateException,
  cancelException,
  retryPendingMirror,
} from './exception-mirror';
import type { ExceptionMirrorPort } from './exception-mirror';
import { readLocalException, readStoredException } from './local-exception';

const TOKEN = 'access-token';
const NOW = new Date('2026-10-27T12:00:00.000Z');

/**
 * A one-row double of `LOCAL_FILTER_EXCEPTION`.
 *
 * The statements are recognised by shape rather than parsed: the table has a
 * single row, and what the tests care about is the stored window and the clock,
 * not SQLite itself.
 */
function fakeDb() {
  let row: Record<string, unknown> | null = null;

  const db: SqliteExecutor = {
    execAsync: async () => undefined,
    runAsync: async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith('DELETE')) {
        row = null;
        return;
      }
      if (sql.startsWith('INSERT')) {
        const [effective, silenceEffective, mode, before, silenceBefore, start, expiry, synced] =
          params as [string, number, string, string, number, string, string, string | null];
        row = {
          profile_status_effective: effective,
          silence_filter_effective: silenceEffective,
          exception_mode: mode,
          profile_status_before: before,
          silence_filter_before: silenceBefore,
          exception_started_at: start,
          exception_expires_at: expiry,
          synced_at: synced,
        };
        return;
      }
      if (sql.startsWith('UPDATE')) {
        if (row !== null) {
          row.synced_at = params[0];
        }
      }
    },
    getAllAsync: async <T,>() => (row === null ? [] : [row as T]),
    withTransactionAsync: async (fn: () => Promise<void>) => {
      await fn();
    },
  };

  return { db, row: () => row };
}

function status(overrides: Partial<TemporaryExceptionStatus> = {}): TemporaryExceptionStatus {
  return { active: true, exception: null, cloudActive: true, ...overrides };
}

function harness(options: { failMirror?: boolean } = {}) {
  const { db, row } = fakeDb();
  const port: ExceptionMirrorPort = {
    activate: jest.fn(async () =>
      options.failMirror
        ? Promise.reject(new Error('offline'))
        : status(),
    ) as ExceptionMirrorPort['activate'],
    cancel: jest.fn(async () => status({ active: false })) as ExceptionMirrorPort['cancel'],
  };

  return { db, port, row };
}

describe('temporary exception mirror (Spec 020 RF-8, RF-9, RF-15)', () => {
  it('writes the window locally before mirroring it', async () => {
    const { db, port, row } = harness();

    const window = await activateException(db, port, TOKEN, 'DIRECT_RING', 15, NOW);

    expect(row()).toMatchObject({
      exception_mode: 'DIRECT_RING',
      exception_started_at: NOW.toISOString(),
      exception_expires_at: '2026-10-27T12:15:00.000Z',
    });
    expect(window).toEqual({
      mode: 'DIRECT_RING',
      startedAt: NOW.toISOString(),
      expiresAt: '2026-10-27T12:15:00.000Z',
      durationMinutes: 15,
      cloudActive: true,
    });
    expect(port.activate).toHaveBeenCalledWith(
      TOKEN,
      'DIRECT_RING',
      15,
      '2026-10-27T12:15:00.000Z',
    );
  });

  it('keeps the local window when the mirror fails (RF-9, RF-15)', async () => {
    const { db, port, row } = harness({ failMirror: true });

    const window = await activateException(db, port, TOKEN, 'BASIC_SCREENING', 30, NOW);

    expect(window.cloudActive).toBe(false);
    expect(row()?.synced_at).toBeNull();
    expect((await readLocalException(db, NOW))?.mode).toBe('BASIC_SCREENING');
  });

  it('reports no window once the device clock passes the expiry (RF-9, RF-10)', async () => {
    const { db, port } = harness();
    await activateException(db, port, TOKEN, 'DIRECT_RING', 15, NOW);

    const after = new Date(NOW.getTime() + 16 * 60_000);

    expect(await readLocalException(db, after)).toBeNull();
    expect(await readStoredException(db)).not.toBeNull();
  });

  it('clears the window and mirrors the cancellation (RF-11)', async () => {
    const { db, port, row } = harness();
    await activateException(db, port, TOKEN, 'DIRECT_RING', 15, NOW);

    await cancelException(db, port, TOKEN);

    expect(row()).toBeNull();
    expect(port.cancel).toHaveBeenCalledWith(TOKEN);
  });

  it('still clears locally when the cancellation cannot reach the backend', async () => {
    const { db, port, row } = harness();
    await activateException(db, port, TOKEN, 'DIRECT_RING', 15, NOW);
    (port.cancel as jest.Mock).mockRejectedValueOnce(new Error('offline'));

    await cancelException(db, port, TOKEN);

    expect(row()).toBeNull();
  });

  it('retries a pending mirror with the device expiry, not a fresh duration (RF-15)', async () => {
    const { db, port } = harness({ failMirror: true });
    await activateException(db, port, TOKEN, 'DIRECT_RING', 15, NOW);
    (port.activate as jest.Mock).mockResolvedValue(status());

    const later = new Date(NOW.getTime() + 10 * 60_000);
    const mirrored = await retryPendingMirror(db, port, TOKEN, later);

    expect(mirrored).toBe(true);
    // The expiry the device already counts, so the cloud copy does not outlive it.
    expect(port.activate).toHaveBeenLastCalledWith(
      TOKEN,
      'DIRECT_RING',
      15,
      '2026-10-27T12:15:00.000Z',
    );
    expect((await readLocalException(db, later))?.syncedAt).not.toBeNull();
  });

  it('does nothing to retry an already-mirrored window', async () => {
    const { db, port } = harness();
    await activateException(db, port, TOKEN, 'DIRECT_RING', 15, NOW);

    const mirrored = await retryPendingMirror(db, port, TOKEN, NOW);

    expect(mirrored).toBe(true);
    expect(port.activate).toHaveBeenCalledTimes(1);
  });

  it('does not retry an expired window', async () => {
    const { db, port } = harness({ failMirror: true });
    await activateException(db, port, TOKEN, 'DIRECT_RING', 15, NOW);
    (port.activate as jest.Mock).mockClear();

    const mirrored = await retryPendingMirror(db, port, TOKEN, new Date(NOW.getTime() + 16 * 60_000));

    expect(mirrored).toBe(false);
    expect(port.activate).not.toHaveBeenCalled();
  });

  it('replaces the window on a second activation instead of stacking rows', async () => {
    const { db, port } = harness();
    await activateException(db, port, TOKEN, 'DIRECT_RING', 15, NOW);

    await activateException(db, port, TOKEN, 'BASIC_SCREENING', 60, new Date(NOW.getTime() + 60_000));

    expect((await readStoredException(db))?.mode).toBe('BASIC_SCREENING');
  });
});
