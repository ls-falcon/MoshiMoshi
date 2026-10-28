import type { PrismaService } from '../../../prisma/prisma.service';
import { TemporaryExceptionService } from './temporary-exception.service';

const USER_ID = 7;
const NOW = new Date('2026-10-27T12:00:00.000Z');

interface Row {
  user_id: number;
  profile_status: string;
  silence_filter_active: boolean;
  temp_exception_active: boolean;
  exception_expires_at: Date | null;
  exception_started_at: Date | null;
  exception_mode: string | null;
  profile_status_before: string | null;
  silence_filter_before: boolean | null;
}

interface FakeStore {
  filteringConfig: {
    findUnique: jest.Mock;
    findMany: jest.Mock;
    upsert: jest.Mock;
    update: jest.Mock;
  };
  $transaction: jest.Mock;
}

function harness(config: Partial<Row> | null = null) {
  const rows: Row[] = [];
  if (config !== null) {
    rows.push({
      user_id: USER_ID,
      profile_status: 'MEETING',
      silence_filter_active: true,
      temp_exception_active: false,
      exception_expires_at: null,
      exception_started_at: null,
      exception_mode: null,
      profile_status_before: null,
      silence_filter_before: null,
      ...config,
    });
  }

  const store: FakeStore = {
    filteringConfig: {
      findUnique: jest.fn(async (args: { where: { user_id: number } }) => {
        const row = rows.find((entry) => entry.user_id === args.where.user_id);
        return row === undefined ? null : { ...row };
      }),
      findMany: jest.fn(async (args: { where: Record<string, unknown> }) => {
        const where = args.where as {
          temp_exception_active?: boolean;
          exception_expires_at?: { lte: Date };
        };
        return rows
          .filter((row) => {
            if (
              where.temp_exception_active !== undefined &&
              row.temp_exception_active !== where.temp_exception_active
            ) {
              return false;
            }
            if (where.exception_expires_at?.lte !== undefined) {
              const expiry = row.exception_expires_at;
              if (expiry === null || expiry.getTime() > where.exception_expires_at.lte.getTime()) {
                return false;
              }
            }
            return true;
          })
          .map((row) => ({ ...row }));
      }),
      upsert: jest.fn(
        async (args: {
          where: { user_id: number };
          create: Partial<Row>;
          update: Partial<Row>;
        }) => {
          const existing = rows.find((entry) => entry.user_id === args.where.user_id);
          if (existing) {
            Object.assign(existing, args.update);
            return { ...existing };
          }
          const created: Row = {
            user_id: args.where.user_id,
            profile_status: 'AVAILABLE',
            silence_filter_active: false,
            temp_exception_active: false,
            exception_expires_at: null,
            exception_started_at: null,
            exception_mode: null,
            profile_status_before: null,
            silence_filter_before: null,
            ...args.create,
          };
          rows.push(created);
          return { ...created };
        },
      ),
      update: jest.fn(
        async (args: { where: { user_id: number }; data: Partial<Row> }) => {
          const existing = rows.find((entry) => entry.user_id === args.where.user_id);
          if (!existing) {
            throw new Error('not found');
          }
          Object.assign(existing, args.data);
          return { ...existing };
        },
      ),
    },
    $transaction: jest.fn(async (arg: unknown) => {
      if (typeof arg === 'function') {
        return (arg as (tx: unknown) => Promise<unknown>)(store);
      }
      return Promise.all(arg as Promise<unknown>[]);
    }),
  };

  const service = new TemporaryExceptionService(store as unknown as PrismaService);
  return { service, store, rows };
}

describe('TemporaryExceptionService (Spec 020)', () => {
  it('snapshots the configuration in force and relaxes it (RF-8, RF-10)', async () => {
    const { service, rows } = harness();

    const status = await service.activate(USER_ID, 'DIRECT_RING', 15, NOW);

    expect(status.active).toBe(true);
    expect(status.cloudActive).toBe(true);
    expect(status.exception).toEqual({
      mode: 'DIRECT_RING',
      startedAt: NOW.toISOString(),
      expiresAt: '2026-10-27T12:15:00.000Z',
    });
    expect(rows[0]).toMatchObject({
      profile_status: 'AVAILABLE',
      silence_filter_active: false,
      profile_status_before: 'AVAILABLE',
      silence_filter_before: false,
      temp_exception_active: true,
    });
  });

  it('captures a non-default configuration before relaxing it', async () => {
    const { service, rows } = harness({ profile_status: 'MEETING', silence_filter_active: true });

    await service.activate(USER_ID, 'BASIC_SCREENING', 30, NOW);

    expect(rows[0].profile_status_before).toBe('MEETING');
    expect(rows[0].silence_filter_before).toBe(true);
    expect(rows[0].profile_status).toBe('AVAILABLE');
    expect(rows[0].silence_filter_active).toBe(false);
  });

  it('does not destroy the original snapshot when a live window is renewed (RF-10)', async () => {
    const { service, rows } = harness({ profile_status: 'REST', silence_filter_active: true });

    await service.activate(USER_ID, 'DIRECT_RING', 15, NOW);
    const later = new Date(NOW.getTime() + 5 * 60_000);
    const renewed = await service.activate(USER_ID, 'BASIC_SCREENING', 60, later);

    // The second activation replaced the mode and recomputed the expiry, but the
    // snapshot still holds REST/true, never the relaxed AVAILABLE/false.
    expect(rows[0].profile_status_before).toBe('REST');
    expect(rows[0].silence_filter_before).toBe(true);
    expect(renewed.exception).toMatchObject({
      mode: 'BASIC_SCREENING',
      expiresAt: '2026-10-27T13:05:00.000Z',
    });
  });

  it('reports the mirror state so the screen can say cloud relaxation is pending (RF-15)', async () => {
    const { service } = harness();

    const pending = await service.getStatus(USER_ID, NOW);

    expect(pending).toEqual({ active: false, exception: null, cloudActive: false });
  });

  it('treats an expired window as inactive even before the restore job runs (RF-10)', async () => {
    const { service } = harness({
      temp_exception_active: true,
      exception_mode: 'DIRECT_RING',
      exception_started_at: NOW,
      exception_expires_at: new Date(NOW.getTime() + 15 * 60_000),
    });

    const after = new Date(NOW.getTime() + 16 * 60_000);
    const status = await service.getStatus(USER_ID, after);

    expect(status.active).toBe(false);
    expect(status.cloudActive).toBe(false);
    expect(await service.activeMode(USER_ID, after)).toBeNull();
    expect(await service.activeMode(USER_ID, NOW)).toBe('DIRECT_RING');
  });

  it('cancels without creating a window for an untouched account (RF-11)', async () => {
    const { service, store } = harness({ profile_status: 'WORK' });

    const status = await service.cancel(USER_ID, NOW);

    expect(status.active).toBe(false);
    expect(store.filteringConfig.update).not.toHaveBeenCalled();
  });

  it('restores the pre-activation configuration on cancel (RF-11)', async () => {
    const { service, rows } = harness({ profile_status: 'MEETING', silence_filter_active: true });

    await service.activate(USER_ID, 'DIRECT_RING', 15, NOW);
    const status = await service.cancel(USER_ID, NOW);

    expect(status.active).toBe(false);
    expect(status.exception).toBeNull();
    expect(rows[0]).toMatchObject({
      profile_status: 'MEETING',
      silence_filter_active: true,
      temp_exception_active: false,
      exception_mode: null,
      profile_status_before: null,
      silence_filter_before: null,
    });
  });

  it('restores every due window in one transaction, and a second run is a no-op (RF-10)', async () => {
    const { service, rows } = harness({ profile_status: 'REST', silence_filter_active: true });
    await service.activate(USER_ID, 'DIRECT_RING', 15, NOW);

    const restored = await service.restoreExpired(new Date(NOW.getTime() + 16 * 60_000));
    const again = await service.restoreExpired(new Date(NOW.getTime() + 17 * 60_000));

    expect(restored).toBe(1);
    expect(again).toBe(0);
    expect(rows[0]).toMatchObject({
      profile_status: 'REST',
      silence_filter_active: true,
      temp_exception_active: false,
    });
  });

  it('leaves a window that has not expired alone', async () => {
    const { service, rows } = harness();
    await service.activate(USER_ID, 'DIRECT_RING', 60, NOW);

    const restored = await service.restoreExpired(new Date(NOW.getTime() + 30 * 60_000));

    expect(restored).toBe(0);
    expect(rows[0].temp_exception_active).toBe(true);
  });

  it('fails open when the lookup throws, so signalling is never relaxed by accident', async () => {
    const { service, store } = harness();
    store.filteringConfig.findUnique.mockRejectedValueOnce(new Error('db down'));

    await expect(service.activeMode(USER_ID, NOW)).resolves.toBeNull();
  });
});
