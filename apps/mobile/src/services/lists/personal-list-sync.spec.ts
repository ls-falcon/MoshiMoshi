import {
  hashListedNumber,
  derivePersonalListKey,
} from '@moshimoshi/shared';
import type { PersonalListKind } from '@moshimoshi/shared';

import type { SqliteExecutor } from '../database/database';
import type { StoredSession } from '../../auth/session';
import {
  deletePendingListChanges,
  enqueuePendingListChange,
  readPendingListChanges,
} from './personal-list-outbox';
import { resetPersonalListSyncForTests, flushPersonalListSync, createSyncingPersonalListStore } from './personal-list-sync';
import type {
  ListMutationResult,
  PersonalListStore,
} from './personal-list-store';
import type { OutboxAction } from './personal-list-outbox';

const SESSION: StoredSession = {
  userId: 7,
  accessToken: 'token-7',
  refreshToken: 'refresh-7',
};
const KEY = derivePersonalListKey('test-secret', SESSION.userId);

interface PendingRow {
  pending_id: number;
  user_id: number;
  phone_number: string;
  list_type: PersonalListKind;
  action: OutboxAction;
  created_at: string;
}

class FakeDb implements SqliteExecutor {
  rows: PendingRow[] = [];
  executed: string[] = [];
  paramsList: unknown[][] = [];
  nextId = 0;

  async execAsync(sql: string): Promise<void> {
    this.executed.push(sql);
  }

  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    this.executed.push(sql);
    this.paramsList.push(params);

    if (/PENDING_LIST_SYNC/i.test(sql) && /LIMIT/i.test(sql)) {
      const limit = Number(params[params.length - 1]);
      return this.rows.slice(0, limit).map((row) => ({ ...row })) as T[];
    }

    return [] as T[];
  }

  async runAsync(sql: string, params?: unknown[]): Promise<unknown> {
    this.executed.push(sql);
    if (params) this.paramsList.push(params);

    if (/DELETE FROM .*PENDING_LIST_SYNC WHERE user_id = \? AND phone_number = \?/i.test(sql)) {
      const [userId, phoneNumber] = params as [number, string];
      const before = this.rows.length;
      this.rows = this.rows.filter(
        (row) => !(row.user_id === userId && row.phone_number === phoneNumber),
      );
      return { changes: before - this.rows.length };
    }

    if (/INSERT INTO .*PENDING_LIST_SYNC/i.test(sql)) {
      const row: PendingRow = {
        pending_id: (this.nextId += 1),
        user_id: params![0] as number,
        phone_number: params![1] as string,
        list_type: params![2] as PersonalListKind,
        action: params![3] as OutboxAction,
        created_at: params![4] as string,
      };
      this.rows.push(row);
      return { changes: 1, lastInsertRowId: row.pending_id };
    }

    if (/DELETE FROM .*PENDING_LIST_SYNC WHERE pending_id IN /i.test(sql)) {
      const pendingIds = params as number[];
      const before = this.rows.length;
      this.rows = this.rows.filter((row) => !pendingIds.includes(row.pending_id));
      return { changes: before - this.rows.length };
    }

    return { changes: 0 };
  }

  async withTransactionAsync(fn: () => Promise<void>): Promise<void> {
    await fn();
  }
}

function hashOf(phoneNumber: string): string {
  return hashListedNumber(KEY, phoneNumber);
}

describe('personal-list outbox', () => {
  beforeEach(() => {
    resetPersonalListSyncForTests();
  });

  it('keeps only the latest pending change per number', async () => {
    const db = new FakeDb();

    await enqueuePendingListChange(db, SESSION.userId, '+51999999999', 'ALLOW', 'ADD');
    await enqueuePendingListChange(db, SESSION.userId, '+51999999999', 'BLOCK', 'ADD');
    await enqueuePendingListChange(db, SESSION.userId, '+51888888888', 'ALLOW', 'ADD');
    await enqueuePendingListChange(db, SESSION.userId, '+51888888888', 'ALLOW', 'REMOVE');

    const rows = await readPendingListChanges(db, SESSION.userId, 500);

    expect(rows).toEqual([
      { pendingId: 2, userId: SESSION.userId, phoneNumber: '+51999999999', listType: 'BLOCK', action: 'ADD', createdAt: rows[0].createdAt },
      { pendingId: 4, userId: SESSION.userId, phoneNumber: '+51888888888', listType: 'ALLOW', action: 'REMOVE', createdAt: rows[1].createdAt },
    ]);
  });

  it('deletes exactly the drained rows', async () => {
    const db = new FakeDb();
    await enqueuePendingListChange(db, SESSION.userId, '+51999999999', 'ALLOW', 'ADD');
    await enqueuePendingListChange(db, SESSION.userId, '+51888888888', 'ALLOW', 'ADD');

    await deletePendingListChanges(db, [1]);

    const rows = await readPendingListChanges(db, SESSION.userId, 500);
    expect(rows).toHaveLength(1);
    expect(rows[0].phoneNumber).toBe('+51888888888');
  });
});

type SyncDeps = {
  loadSession: jest.Mock;
  fetchKey: jest.Mock;
  send: jest.Mock;
  scheduleRetry: jest.Mock;
};

function makeDbWith(rows: Omit<PendingRow, 'pending_id'>[]): FakeDb {
  const db = new FakeDb();
  db.rows = rows.map((row, index) => ({ ...row, pending_id: index + 1 }));
  db.nextId = rows.length;
  return db;
}

describe('flushPersonalListSync', () => {
  it('does nothing when there is no session', async () => {
    const deps: SyncDeps = {
      loadSession: jest.fn().mockResolvedValue(null),
      fetchKey: jest.fn(),
      send: jest.fn(),
      scheduleRetry: jest.fn(),
    };

    const ok = await flushPersonalListSync({
        loadSession: deps.loadSession,
        fetchKey: deps.fetchKey,
        send: deps.send,
        scheduleRetry: deps.scheduleRetry,
      });

    expect(ok).toBe(false);
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.scheduleRetry).not.toHaveBeenCalled();
  });

  it('sends the hashed delta and deletes what it sent', async () => {
    const rows = [
      { user_id: SESSION.userId, phone_number: '+51999999999', list_type: 'ALLOW' as const, action: 'ADD' as const, created_at: 't1' },
    ];
    const db = makeDbWith(rows);
    const deps: SyncDeps = {
      loadSession: jest.fn().mockResolvedValue(SESSION),
      fetchKey: jest.fn().mockResolvedValue(KEY),
      send: jest.fn().mockResolvedValue(undefined),
      scheduleRetry: jest.fn(),
    };

    const ok = await flushPersonalListSync({
        loadSession: deps.loadSession,
        openDatabase: () => Promise.resolve(db),
        fetchKey: deps.fetchKey,
        send: deps.send,
        scheduleRetry: deps.scheduleRetry,
      });

    expect(ok).toBe(true);
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(deps.send).toHaveBeenCalledWith(SESSION.accessToken, [
      { listType: 'ALLOW', action: 'ADD', numberHash: hashOf('+51999999999') },
    ]);
    const deletes = db.executed.filter((sql) => /pending_id IN/i.test(sql));
    expect(deletes).toHaveLength(1);
    expect(db.paramsList[db.executed.indexOf(deletes[0])]).toEqual([1]);
    expect(deps.scheduleRetry).not.toHaveBeenCalled();
  });

  it('collapses ADD then REMOVE for the same number into one removal', async () => {
    const rows = [
      { user_id: SESSION.userId, phone_number: '+51999999999', list_type: 'ALLOW' as const, action: 'ADD' as const, created_at: 't1' },
      { user_id: SESSION.userId, phone_number: '+51999999999', list_type: 'ALLOW' as const, action: 'REMOVE' as const, created_at: 't2' },
    ];
    const db = makeDbWith(rows);
    const deps: SyncDeps = {
      loadSession: jest.fn().mockResolvedValue(SESSION),
      fetchKey: jest.fn().mockResolvedValue(KEY),
      send: jest.fn().mockResolvedValue(undefined),
      scheduleRetry: jest.fn(),
    };

    await flushPersonalListSync({
        loadSession: deps.loadSession,
        openDatabase: () => Promise.resolve(db),
        fetchKey: deps.fetchKey,
        send: deps.send,
        scheduleRetry: deps.scheduleRetry,
      });

    expect(deps.send).toHaveBeenCalledWith(SESSION.accessToken, [
      { listType: 'ALLOW', action: 'REMOVE', numberHash: hashOf('+51999999999') },
    ]);
    expect(db.rows).toHaveLength(0);
  });

  it('drains more than one batch', async () => {
    const rows = Array.from({ length: 501 }, (_, index) => ({
      user_id: SESSION.userId,
      phone_number: `+51999${String(index).padStart(6, '0')}`,
      list_type: 'ALLOW' as const,
      action: 'ADD' as const,
      created_at: 't',
    }));
    const db = makeDbWith(rows);
    const deps: SyncDeps = {
      loadSession: jest.fn().mockResolvedValue(SESSION),
      fetchKey: jest.fn().mockResolvedValue(KEY),
      send: jest.fn().mockResolvedValue(undefined),
      scheduleRetry: jest.fn(),
    };

    const ok = await flushPersonalListSync({
        loadSession: deps.loadSession,
        openDatabase: () => Promise.resolve(db),
        fetchKey: deps.fetchKey,
        send: deps.send,
        scheduleRetry: deps.scheduleRetry,
      });

    expect(ok).toBe(true);
    expect(deps.send).toHaveBeenCalledTimes(2);
    expect(deps.send.mock.calls[0][1]).toHaveLength(500);
    expect(deps.send.mock.calls[1][1]).toHaveLength(1);
    expect(db.rows).toHaveLength(0);
  });

  it('retries on failure', async () => {
    const db = makeDbWith([
      { user_id: SESSION.userId, phone_number: '+51999999999', list_type: 'ALLOW' as const, action: 'ADD' as const, created_at: 't' },
    ]);
    const deps: SyncDeps = {
      loadSession: jest.fn().mockResolvedValue(SESSION),
      fetchKey: jest.fn().mockResolvedValue(KEY),
      send: jest.fn().mockRejectedValue(new Error('down')),
      scheduleRetry: jest.fn(),
    };

    const ok = await flushPersonalListSync({
        loadSession: deps.loadSession,
        openDatabase: () => Promise.resolve(db),
        fetchKey: deps.fetchKey,
        send: deps.send,
        scheduleRetry: deps.scheduleRetry,
      });

    expect(ok).toBe(false);
    expect(deps.scheduleRetry).toHaveBeenCalledTimes(1);
    expect(db.rows).toHaveLength(1);
  });
});

describe('createSyncingPersonalListStore', () => {
  it('queues an accepted addition and does not queue a rejection', async () => {
    const base = {
      list: jest.fn(),
      add: jest.fn().mockResolvedValue({ ok: true, removedFrom: null } as ListMutationResult),
      update: jest.fn(),
      remove: jest.fn(),
    } as unknown as PersonalListStore;
    const db = new FakeDb();
    const runtime = {
      loadSession: jest.fn().mockResolvedValue(SESSION),
      openDatabase: () => Promise.resolve(db),
      flush: jest.fn().mockResolvedValue(true),
    };

    const store = createSyncingPersonalListStore(base, runtime);
    const result = await store.add('ALLOW', '+51999999999');

    expect(result).toEqual({ ok: true, removedFrom: null });
    const inserts = db.executed.filter((sql) => /INSERT INTO .*PENDING_LIST_SYNC/i.test(sql));
    expect(inserts).toHaveLength(1);
    expect(db.paramsList[db.executed.indexOf(inserts[0])]).toEqual([
      SESSION.userId,
      '+51999999999',
      'ALLOW',
      'ADD',
      expect.any(String),
    ]);
    expect(runtime.flush).toHaveBeenCalled();
  });

  it('never queues a device-only display name', async () => {
    const applyDisplayNames = jest.fn().mockResolvedValue(undefined);
    const base = {
      list: jest.fn(),
      add: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
      applyDisplayNames,
    } as unknown as PersonalListStore;
    const db = new FakeDb();
    const runtime = {
      loadSession: jest.fn().mockResolvedValue(SESSION),
      openDatabase: () => Promise.resolve(db),
      flush: jest.fn().mockResolvedValue(true),
    };

    const store = createSyncingPersonalListStore(base, runtime);
    await store.applyDisplayNames([
      { kind: 'ALLOW', phoneNumber: '+51999999999', displayName: 'Ana Torres' },
    ]);

    expect(applyDisplayNames).toHaveBeenCalledWith([
      { kind: 'ALLOW', phoneNumber: '+51999999999', displayName: 'Ana Torres' },
    ]);
    expect(
      db.executed.filter((sql) => /INSERT INTO .*PENDING_LIST_SYNC/i.test(sql)),
    ).toHaveLength(0);
    expect(runtime.flush).not.toHaveBeenCalled();
  });

  it('queues an edit as a removal plus an addition', async () => {
    const base = {
      list: jest.fn(),
      add: jest.fn(),
      update: jest.fn().mockResolvedValue({ ok: true, removedFrom: null } as ListMutationResult),
      remove: jest.fn(),
    } as unknown as PersonalListStore;
    const db = new FakeDb();
    const runtime = {
      loadSession: jest.fn().mockResolvedValue(SESSION),
      openDatabase: () => Promise.resolve(db),
      flush: jest.fn().mockResolvedValue(true),
    };

    const store = createSyncingPersonalListStore(base, runtime);
    await store.update('ALLOW', '+51999999999', '+51888888888');

    const inserts = db.executed.filter((sql) => /INSERT INTO .*PENDING_LIST_SYNC/i.test(sql));
    expect(inserts).toHaveLength(2);
    const params: unknown[][] = [];
    for (const [index, sql] of db.executed.entries()) {
      if (/INSERT INTO .*PENDING_LIST_SYNC/i.test(sql)) {
        params.push(db.paramsList[index]);
      }
    }
    expect(params).toEqual([
      [SESSION.userId, '+51999999999', 'ALLOW', 'REMOVE', expect.any(String)],
      [SESSION.userId, '+51888888888', 'ALLOW', 'ADD', expect.any(String)],
    ]);
  });

  it('queues a removal', async () => {
    const base = {
      list: jest.fn(),
      add: jest.fn(),
      update: jest.fn(),
      remove: jest.fn().mockResolvedValue(undefined),
    } as unknown as PersonalListStore;
    const db = new FakeDb();
    const runtime = {
      loadSession: jest.fn().mockResolvedValue(SESSION),
      openDatabase: () => Promise.resolve(db),
      flush: jest.fn().mockResolvedValue(true),
    };

    const store = createSyncingPersonalListStore(base, runtime);
    await store.remove('BLOCK', '+51777777777');

    const inserts = db.executed.filter((sql) => /INSERT INTO .*PENDING_LIST_SYNC/i.test(sql));
    expect(inserts).toHaveLength(1);
    expect(db.paramsList[db.executed.indexOf(inserts[0])]).toEqual([
      SESSION.userId,
      '+51777777777',
      'BLOCK',
      'REMOVE',
      expect.any(String),
    ]);
  });
});
