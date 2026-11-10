import type { SqliteExecutor } from '../database/database';
import {
  LOCAL_BLACKLIST_TABLE,
  LOCAL_WHITELIST_TABLE,
} from '../database/schema';
import {
  addPersonalEntry,
  applyContactNames,
  deletePersonalEntry,
  listPersonalEntries,
  updatePersonalEntry,
} from './personal-list-store';

type Row = Record<string, unknown>;

/** Emulates only the statements the store issues, including their order. */
class FakeListDatabase implements SqliteExecutor {
  readonly tables: Record<string, Row[]> = {
    [LOCAL_WHITELIST_TABLE]: [],
    [LOCAL_BLACKLIST_TABLE]: [],
  };
  readonly executed: string[] = [];

  async execAsync(sql: string): Promise<void> {
    this.executed.push(sql);
  }

  async runAsync(sql: string, params: unknown[] = []): Promise<unknown> {
    this.executed.push(sql);

    const insert = /^INSERT INTO (\w+) \(phone_number, (\w+)\)/i.exec(sql);
    if (insert) {
      const [, table, dateColumn] = insert;
      this.tables[table].push({
        phone_number: params[0],
        [dateColumn]: params[1],
      });
      return { changes: 1 };
    }

    const remove = /^DELETE FROM (\w+) WHERE phone_number = \?/i.exec(sql);
    if (remove) {
      const [, table] = remove;
      const before = this.tables[table].length;
      this.tables[table] = this.tables[table].filter(
        (row) => row.phone_number !== params[0],
      );
      return { changes: before - this.tables[table].length };
    }

    const update = /^UPDATE (\w+) SET phone_number = \?, display_name = NULL WHERE phone_number = \?/i.exec(sql);
    if (update) {
      const [, table] = update;
      let changes = 0;
      for (const row of this.tables[table]) {
        if (row.phone_number === params[1]) {
          row.phone_number = params[0];
          row.display_name = null;
          changes += 1;
        }
      }
      return { changes };
    }

    const updateName = /^UPDATE (\w+) SET display_name = \? WHERE phone_number = \?/i.exec(sql);
    if (updateName) {
      const [, table] = updateName;
      let changes = 0;
      for (const row of this.tables[table]) {
        if (row.phone_number === params[1]) {
          row.display_name = params[0] ?? null;
          changes += 1;
        }
      }
      return { changes };
    }

    return { changes: 0 };
  }

  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    this.executed.push(sql);
    const table = /FROM (\w+)/i.exec(sql)?.[1] ?? '';

    if (/COUNT\(\*\)/i.test(sql)) {
      return [{ count: this.tables[table].length }] as T[];
    }

    if (/SELECT 1 AS found/i.test(sql)) {
      const found = this.tables[table].some(
        (row) => row.phone_number === params[0],
      );
      return (found ? [{ found: 1 }] : []) as T[];
    }

    const dateColumn = /AS added_at/i.test(sql)
      ? table === LOCAL_WHITELIST_TABLE
        ? 'created_at'
        : 'blocked_at'
      : '';
    return [...this.tables[table]]
      .sort((left, right) => {
        const byDate = String(right[dateColumn]).localeCompare(
          String(left[dateColumn]),
        );
        return byDate !== 0
          ? byDate
          : String(left.phone_number).localeCompare(String(right.phone_number));
      })
      .map((row) => ({
        phone_number: row.phone_number,
        added_at: row[dateColumn],
        display_name: row.display_name ?? null,
      })) as T[];
  }

  async withTransactionAsync(fn: () => Promise<void>): Promise<void> {
    this.executed.push('BEGIN');
    await fn();
    this.executed.push('COMMIT');
  }
}

function phone(index: number): string {
  return `+519000${String(index).padStart(4, '0')}`;
}

describe('personal list store (Spec 015 RF-1 through RF-7, RF-23)', () => {
  let db: FakeListDatabase;

  beforeEach(() => {
    db = new FakeListDatabase();
  });

  describe('add', () => {
    it('inserts the normalized number and returns it with its date', async () => {
      const now = new Date('2026-10-20T12:00:00.000Z');

      const result = await addPersonalEntry(db, 'ALLOW', '+51999999999', now);

      expect(result).toEqual({ ok: true, removedFrom: null });
      expect(await listPersonalEntries(db, 'ALLOW')).toEqual([
        {
          phoneNumber: '+51999999999',
          list: 'ALLOW',
          addedAt: now.toISOString(),
        },
      ]);
      expect(db.executed).toContain('BEGIN');
      expect(db.executed).toContain('COMMIT');
    });

    it('rejects a duplicate in the same list without touching either table', async () => {
      await addPersonalEntry(db, 'BLOCK', '+51999999999');
      db.executed.length = 0;

      const result = await addPersonalEntry(db, 'BLOCK', '+51999999999');

      expect(result).toEqual({ ok: false, reason: 'DUPLICATE' });
      expect(db.tables[LOCAL_BLACKLIST_TABLE]).toHaveLength(1);
      expect(db.executed.some((sql) => /^INSERT/i.test(sql))).toBe(false);
    });

    it('moves a number out of the other list in the same operation (RF-7)', async () => {
      await addPersonalEntry(db, 'BLOCK', '+51999999999');

      const result = await addPersonalEntry(db, 'ALLOW', '+51999999999');

      expect(result).toEqual({ ok: true, removedFrom: 'BLOCK' });
      expect(await listPersonalEntries(db, 'BLOCK')).toEqual([]);
      expect(await listPersonalEntries(db, 'ALLOW')).toHaveLength(1);
    });

    it('rejects an addition at the 1,000-entry cap (RF-1)', async () => {
      for (let index = 0; index < 1000; index += 1) {
        await addPersonalEntry(db, 'ALLOW', phone(index));
      }
      db.executed.length = 0;

      const result = await addPersonalEntry(db, 'ALLOW', '+51911111111');

      expect(result).toEqual({ ok: false, reason: 'LIST_FULL' });
      expect(db.tables[LOCAL_WHITELIST_TABLE]).toHaveLength(1000);
      expect(db.executed.some((sql) => /^INSERT/i.test(sql))).toBe(false);
    });

    it('refuses a value that is not strict E.164', async () => {
      await expect(addPersonalEntry(db, 'ALLOW', '999999999')).rejects.toThrow();
      expect(db.tables[LOCAL_WHITELIST_TABLE]).toEqual([]);
    });
  });

  describe('update', () => {
    it('replaces the number and keeps the date it was added', async () => {
      const addedAt = new Date('2026-10-01T12:00:00.000Z');
      await addPersonalEntry(db, 'ALLOW', '+51999999999', addedAt);

      const result = await updatePersonalEntry(
        db,
        'ALLOW',
        '+51999999999',
        '+51888888888',
      );

      expect(result).toEqual({ ok: true, removedFrom: null });
      expect(await listPersonalEntries(db, 'ALLOW')).toEqual([
        {
          phoneNumber: '+51888888888',
          list: 'ALLOW',
          addedAt: addedAt.toISOString(),
        },
      ]);
    });

    it('moves the edited number out of the other list (RF-7)', async () => {
      await addPersonalEntry(db, 'ALLOW', '+51999999999');
      await addPersonalEntry(db, 'BLOCK', '+51888888888');

      const result = await updatePersonalEntry(
        db,
        'ALLOW',
        '+51999999999',
        '+51888888888',
      );

      expect(result).toEqual({ ok: true, removedFrom: 'BLOCK' });
      expect(await listPersonalEntries(db, 'BLOCK')).toEqual([]);
    });

    it('rejects an edit that collides with another entry in the same list', async () => {
      await addPersonalEntry(db, 'ALLOW', '+51999999999');
      await addPersonalEntry(db, 'ALLOW', '+51888888888');

      const result = await updatePersonalEntry(
        db,
        'ALLOW',
        '+51999999999',
        '+51888888888',
      );

      expect(result).toEqual({ ok: false, reason: 'DUPLICATE' });
      expect(db.tables[LOCAL_WHITELIST_TABLE]).toHaveLength(2);
    });

    it('reports a missing entry', async () => {
      const result = await updatePersonalEntry(
        db,
        'ALLOW',
        '+51999999999',
        '+51888888888',
      );

      expect(result).toEqual({ ok: false, reason: 'NOT_FOUND' });
    });

    it('is a no-op when the number does not change', async () => {
      await addPersonalEntry(db, 'ALLOW', '+51999999999');
      db.executed.length = 0;

      const result = await updatePersonalEntry(
        db,
        'ALLOW',
        '+51999999999',
        '+51999999999',
      );

      expect(result).toEqual({ ok: true, removedFrom: null });
      expect(db.executed).not.toContain(
        `UPDATE ${LOCAL_WHITELIST_TABLE} SET phone_number = ? WHERE phone_number = ?`,
      );
    });
  });

  describe('remove and list', () => {
    it('deletes only the requested entry and keeps the other list untouched', async () => {
      await addPersonalEntry(db, 'ALLOW', '+51999999999');
      await addPersonalEntry(db, 'ALLOW', '+51888888888');

      await deletePersonalEntry(db, 'ALLOW', '+51999999999');

      expect(await listPersonalEntries(db, 'ALLOW')).toEqual([
        expect.objectContaining({ phoneNumber: '+51888888888' }),
      ]);
      expect(await listPersonalEntries(db, 'BLOCK')).toEqual([]);
    });

    it('orders the newest entry first', async () => {
      await addPersonalEntry(db, 'BLOCK', '+51999999999', new Date('2026-10-01T12:00:00Z'));
      await addPersonalEntry(db, 'BLOCK', '+51888888888', new Date('2026-10-02T12:00:00Z'));

      const entries = await listPersonalEntries(db, 'BLOCK');

      expect(entries.map((entry) => entry.phoneNumber)).toEqual([
        '+51888888888',
        '+51999999999',
      ]);
    });
  });

  describe('display names (Spec 015)', () => {
    it('stores and clears the device-only name', async () => {
      await addPersonalEntry(db, 'BLOCK', '+51999999999');

      await applyContactNames(db, [
        { kind: 'BLOCK', phoneNumber: '+51999999999', displayName: 'Ana Torres' },
      ]);
      let entries = await listPersonalEntries(db, 'BLOCK');
      expect(entries[0].displayName).toBe('Ana Torres');

      await applyContactNames(db, [
        { kind: 'BLOCK', phoneNumber: '+51999999999', displayName: '' },
      ]);
      entries = await listPersonalEntries(db, 'BLOCK');
      expect(entries[0].displayName).toBeUndefined();
    });

    it('clears the name when the number is edited', async () => {
      await addPersonalEntry(db, 'ALLOW', '+51999999999');
      await applyContactNames(db, [
        { kind: 'ALLOW', phoneNumber: '+51999999999', displayName: 'Ana' },
      ]);

      await updatePersonalEntry(db, 'ALLOW', '+51999999999', '+51888888888');

      const entries = await listPersonalEntries(db, 'ALLOW');
      expect(entries[0].phoneNumber).toBe('+51888888888');
      expect(entries[0].displayName).toBeUndefined();
    });
  });
});
