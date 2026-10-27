import type { SqliteExecutor } from '../database/database';
import { LOCAL_BLACKLIST_TABLE, LOCAL_WHITELIST_TABLE } from '../database/schema';
import { findPersonalListVerdict } from './local-list-filter';

const NUMBER = '+51149876543';

/**
 * Minimal in-memory stand-in for SQLite. It emulates the two equality lookups
 * the filter issues and records the SQL so a test can prove the lookup stays a
 * single indexed equality, never a pattern match.
 */
class FakeSqlite implements SqliteExecutor {
  readonly executed: { sql: string; params: unknown[] }[] = [];

  constructor(
    private readonly tables: { allow?: string[]; block?: string[] } = {},
  ) {}

  async execAsync(): Promise<void> {}

  async runAsync(sql: string, params: unknown[] = []): Promise<unknown> {
    this.executed.push({ sql, params });
    return { changes: 0, lastInsertRowId: 0 };
  }

  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    this.executed.push({ sql, params });
    const number = params[0];
    if (/LOCAL_WHITELIST/i.test(sql)) {
      return (this.tables.allow ?? []).filter((n) => n === number).map(() => ({ present: 1 })) as T[];
    }
    if (/LOCAL_BLACKLIST/i.test(sql)) {
      return (this.tables.block ?? []).filter((n) => n === number).map(() => ({ present: 1 })) as T[];
    }
    return [] as T[];
  }

  async withTransactionAsync<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }
}

describe('local personal-list filter (Spec 015 RF-14, RF-18, RF-23)', () => {
  it('allows a whitelisted number', async () => {
    const db = new FakeSqlite({ allow: [NUMBER] });

    expect(await findPersonalListVerdict(db, NUMBER)).toBe('ALLOW');
  });

  it('blocks a blacklisted number', async () => {
    const db = new FakeSqlite({ block: [NUMBER] });

    expect(await findPersonalListVerdict(db, NUMBER)).toBe('BLOCK');
  });

  it('lets the whitelist win when a number is in both lists (RF-14, RF-18)', async () => {
    const db = new FakeSqlite({ allow: [NUMBER], block: [NUMBER] });

    expect(await findPersonalListVerdict(db, NUMBER)).toBe('ALLOW');
    // Short-circuits: the blacklist is never consulted once the whitelist hits.
    expect(db.executed.every(({ sql }) => !/LOCAL_BLACKLIST/i.test(sql))).toBe(true);
  });

  it('returns no verdict for a number in neither list', async () => {
    const db = new FakeSqlite();

    expect(await findPersonalListVerdict(db, NUMBER)).toBeNull();
  });

  it('queries both lists by equality on the indexed column (RF-23)', async () => {
    const db = new FakeSqlite();

    await findPersonalListVerdict(db, NUMBER);

    expect(db.executed).toHaveLength(2);
    for (const { sql, params } of db.executed) {
      expect(sql).toContain('WHERE phone_number = ?');
      expect(sql).not.toMatch(/\bLIKE\b|\bGLOB\b|%/i);
      expect(params).toEqual([NUMBER]);
    }
    expect(db.executed.map(({ sql }) => sql).join(' ')).toContain(LOCAL_WHITELIST_TABLE);
    expect(db.executed.map(({ sql }) => sql).join(' ')).toContain(LOCAL_BLACKLIST_TABLE);
  });

  it('returns no verdict when the database fails, instead of throwing', async () => {
    const db = new FakeSqlite();
    (db as unknown as { getAllAsync: () => Promise<unknown[]> }).getAllAsync = async () => {
      throw new Error('db closed');
    };

    expect(await findPersonalListVerdict(db, NUMBER)).toBeNull();
  });
});
