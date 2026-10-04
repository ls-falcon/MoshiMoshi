import type { BlockedPrefix as CallHistoryPrefix } from '../../api/calls';
import { LOCAL_BLOCKED_PREFIX_TABLE } from '../database/schema';
import type { SqliteExecutor } from '../database/database';
import { syncBlockedPrefixes, writeBlockedPrefixes } from './prefix-sync.service';

/** Records what SQLite was asked to do so atomicity can be asserted. */
class FakeSqlite implements SqliteExecutor {
  readonly executed: string[] = [];
  readonly params: unknown[][] = [];
  rolledBack = false;
  failOnCommit = false;

  async execAsync(sql: string): Promise<void> {
    this.executed.push(sql);
  }

  async runAsync(sql: string, params: unknown[] = []): Promise<unknown> {
    this.executed.push(sql);
    this.params.push(params);
    return { changes: 1, lastInsertRowId: 1 };
  }

  async getAllAsync<T>(): Promise<T[]> {
    return [] as T[];
  }

  async withTransactionAsync<T>(fn: () => Promise<T>): Promise<T> {
    this.executed.push('BEGIN');
    try {
      const result = await fn();
      if (this.failOnCommit) throw new Error('commit failed');
      this.executed.push('COMMIT');
      return result;
    } catch (error) {
      this.executed.push('ROLLBACK');
      this.rolledBack = true;
      throw error;
    }
  }
}

const PREFIXES: CallHistoryPrefix[] = [
  { prefixId: 1, countryCode: 'PE', prefix: '14', blockedNumber: '+5114', isDefault: false },
  { prefixId: 2, countryCode: 'US', prefix: '800', blockedNumber: '+1800', isDefault: false },
];

function fetchReturning(prefixes: CallHistoryPrefix[] | Error) {
  return jest.fn(async () => {
    if (prefixes instanceof Error) throw prefixes;
    return prefixes;
  });
}

describe('syncBlockedPrefixes (Spec 007 RF-13, RF-14)', () => {
  it('writes the backend prefixes into the local table (RF-13)', async () => {
    const db = new FakeSqlite();

    const count = await syncBlockedPrefixes(db, fetchReturning(PREFIXES));

    expect(count).toBe(2);
    expect(db.executed.some((sql) => sql.includes(`DELETE FROM ${LOCAL_BLOCKED_PREFIX_TABLE}`))).toBe(
      true,
    );
    expect(db.executed.filter((sql) => /INSERT/i.test(sql))).toHaveLength(2);
  });

  it('writes the composed number so the device does not recompute it (RF-5)', async () => {
    const db = new FakeSqlite();

    await syncBlockedPrefixes(db, fetchReturning(PREFIXES));

    expect(db.params.find((params) => params.includes('+5114'))).toBeDefined();
  });

  it('replaces the local set wholesale so a deleted prefix disappears (RF-14)', async () => {
    const db = new FakeSqlite();

    await syncBlockedPrefixes(db, fetchReturning([PREFIXES[0]]));

    expect(db.executed.filter((sql) => /INSERT/i.test(sql))).toHaveLength(1);
  });

  it('does the whole swap in one transaction (RF-14)', async () => {
    const db = new FakeSqlite();

    await syncBlockedPrefixes(db, fetchReturning(PREFIXES));

    expect(db.executed).toContain('BEGIN');
    expect(db.executed).toContain('COMMIT');
    const deleteIndex = db.executed.findIndex((sql) => /DELETE/i.test(sql));
    const insertIndex = db.executed.findIndex((sql) => /INSERT/i.test(sql));
    expect(deleteIndex).toBeLessThan(insertIndex);
  });

  it('keeps the previous local set when the fetch fails (RF-14)', async () => {
    const db = new FakeSqlite();

    await expect(syncBlockedPrefixes(db, fetchReturning(new Error('offline')))).rejects.toThrow(
      'offline',
    );
    // Nothing was deleted, so an offline sync cannot silently unblock every range.
    expect(db.executed.some((sql) => /DELETE/i.test(sql))).toBe(false);
  });

  it('rolls back when the transaction fails, leaving the old set intact (RF-14)', async () => {
    const db = new FakeSqlite();
    db.failOnCommit = true;

    await expect(syncBlockedPrefixes(db, fetchReturning(PREFIXES))).rejects.toThrow('commit failed');

    expect(db.rolledBack).toBe(true);
  });

  it('handles an empty backend list by clearing the local table', async () => {
    const db = new FakeSqlite();

    const count = await syncBlockedPrefixes(db, fetchReturning([]));

    expect(count).toBe(0);
    expect(db.executed.some((sql) => /DELETE/i.test(sql))).toBe(true);
  });
});

/**
 * RF-14's second half: a caller that already holds the authoritative list — the
 * prefix screen, after a successful mutation — persists it without paying for
 * another network round trip.
 */
describe('writeBlockedPrefixes (Spec 007 RF-14)', () => {
  it('writes a caller-supplied list', async () => {
    const db = new FakeSqlite();

    const count = await writeBlockedPrefixes(db, PREFIXES);

    expect(count).toBe(2);
    expect(db.executed.filter((sql) => /INSERT/i.test(sql))).toHaveLength(2);
  });

  it('replaces wholesale so a removed rule disappears locally', async () => {
    const db = new FakeSqlite();

    await writeBlockedPrefixes(db, [PREFIXES[0]]);

    expect(db.executed.filter((sql) => /INSERT/i.test(sql))).toHaveLength(1);
  });

  it('wraps the swap in one transaction', async () => {
    const db = new FakeSqlite();

    await writeBlockedPrefixes(db, PREFIXES);

    expect(db.executed).toContain('BEGIN');
    expect(db.executed).toContain('COMMIT');
  });

  it('rolls back on failure, leaving the previous set intact', async () => {
    const db = new FakeSqlite();
    db.failOnCommit = true;

    await expect(writeBlockedPrefixes(db, PREFIXES)).rejects.toThrow('commit failed');
    expect(db.rolledBack).toBe(true);
  });

  it('clears the table for an empty list', async () => {
    const db = new FakeSqlite();

    expect(await writeBlockedPrefixes(db, [])).toBe(0);
    expect(db.executed.some((sql) => /DELETE/i.test(sql))).toBe(true);
  });
});