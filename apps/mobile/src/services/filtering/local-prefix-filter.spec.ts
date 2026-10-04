import { composeBlockedNumber } from '@moshimoshi/shared';

import type { SqliteExecutor } from '../database/database';
import { findBlockedPrefix } from './local-prefix-filter';

const CALLER = '+51149876543';

/**
 * Minimal in-memory stand-in for SQLite.
 *
 * It records the SQL it was given so a test can assert *what was queried*, which
 * is how RF-5 is enforced here: the filter must never hand a user-supplied value
 * to SQLite as a pattern, so no `LIKE` may reach the engine.
 */
class FakeSqlite implements SqliteExecutor {
  readonly executed: string[] = [];

  constructor(private readonly rows: Array<Record<string, unknown>> = []) {}

  async execAsync(sql: string): Promise<void> {
    this.executed.push(sql);
  }

  async runAsync(sql: string, params: unknown[] = []): Promise<unknown> {
    this.executed.push(sql);
    return { changes: 0, lastInsertRowId: 0, params };
  }

  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    this.executed.push(sql);
    // Only the one query shape the filter uses is emulated.
    if (/country_code\s*=\s*\?/i.test(sql) && /is_active\s*=\s*1/i.test(sql)) {
      return this.rows.filter(
        (row) => row.country_code === params[0] && row.is_active === 1,
      ) as T[];
    }
    return [] as T[];
  }

  async withTransactionAsync<T>(fn: () => Promise<T>): Promise<T> {
    this.executed.push('BEGIN');
    const result = await fn();
    this.executed.push('COMMIT');
    return result;
  }
}

function row(prefixId: number, countryCode: string, prefix: string) {
  return {
    prefix_id: prefixId,
    country_code: countryCode,
    prefix,
    blocked_number: composeBlockedNumber(countryCode, prefix),
    is_active: 1,
  };
}

describe('local prefix filter (Spec 007 RF-5, RF-13, RF-18, RF-19)', () => {
  describe('matching (RF-5, RF-10)', () => {
    it('finds a blocked prefix for the caller country', async () => {
      const db = new FakeSqlite([row(1, 'PE', '14')]);

      const match = await findBlockedPrefix(db, CALLER);

      expect(match).toMatchObject({ prefixId: 1, countryCode: 'PE', blockedNumber: '+5114' });
    });

    it('returns null when the caller is outside every range', async () => {
      const db = new FakeSqlite([row(1, 'PE', '14')]);

      expect(await findBlockedPrefix(db, '+51900000000')).toBeNull();
    });

    it('ignores prefixes belonging to another country (RF-5)', async () => {
      const db = new FakeSqlite([row(1, 'US', '800')]);

      expect(await findBlockedPrefix(db, CALLER)).toBeNull();
    });

    it('never asks SQLite to pattern match (RF-5)', async () => {
      const db = new FakeSqlite([row(1, 'PE', '14')]);

      await findBlockedPrefix(db, CALLER);

      // A LIKE with a user-supplied pattern would be exactly what RF-5 forbids.
      expect(db.executed.some((sql) => /LIKE|GLOB|REGEXP/i.test(sql))).toBe(false);
    });

    it('returns null for a number with no known country (RF-5)', async () => {
      const db = new FakeSqlite([row(1, 'PE', '14')]);

      expect(await findBlockedPrefix(db, '+999123456')).toBeNull();
      expect(await findBlockedPrefix(db, 'not-a-number')).toBeNull();
      expect(db.executed).toHaveLength(0);
    });

    it('returns null when the caller country has no rules at all', async () => {
      const db = new FakeSqlite([]);

      expect(await findBlockedPrefix(db, CALLER)).toBeNull();
    });
  });

  describe('indexed query (RF-19)', () => {
    it('selects only the active prefixes of the caller country', async () => {
      const db = new FakeSqlite([row(1, 'PE', '14')]);

      await findBlockedPrefix(db, CALLER);

      const query = db.executed.find((sql) => /SELECT/i.test(sql)) ?? '';
      expect(query).toMatch(/country_code\s*=\s*\?/i);
      expect(query).toMatch(/is_active\s*=\s*1/i);
      expect(query).toMatch(/LOCAL_BLOCKED_PREFIX/);
    });

    it('passes the country code as a bound parameter, never interpolated', async () => {
      const db = new FakeSqlite([row(1, 'PE', '14')]);

      await findBlockedPrefix(db, CALLER);

      expect(db.executed.some((sql) => /'PE'/.test(sql))).toBe(false);
    });
  });

  describe('latency (RF-18)', () => {
    it('matches inside the 3 ms sub-5 ms budget with many rules', async () => {
      const rows = Array.from({ length: 500 }, (_, index) =>
        row(index + 1, 'PE', `9${String(index).padStart(4, '0')}`),
      );
      // The matching rule is last, so a linear scan cannot short-circuit early.
      rows.push(row(999, 'PE', '14'));
      const db = new FakeSqlite(rows);

      const started = globalThis.performance.now();
      const match = await findBlockedPrefix(db, CALLER);
      const elapsedMs = globalThis.performance.now() - started;

      expect(match?.prefixId).toBe(999);
      expect(elapsedMs).toBeLessThan(3);
    });
  });
});