import type { PrismaService } from '../../../prisma/prisma.service';
import { BlockedPrefixService } from './blocked-prefix.service';

interface PrefixRow {
  prefix_id: number;
  user_id: number;
  country_code: string;
  prefix: string;
  is_default: boolean;
  is_active: boolean;
  created_at: Date;
}

function harness() {
  const rows: PrefixRow[] = [];
  let nextId = 1;

  const delegate = {
    findMany: jest.fn(async (args: { where: Record<string, unknown> }) =>
      rows.filter(
        (row) =>
          Object.entries(args.where).every(([key, value]) => row[key as keyof PrefixRow] === value),
      ),
    ),
    create: jest.fn(async (args: { data: Record<string, unknown> }) => {
      const row: PrefixRow = {
        prefix_id: nextId++,
        user_id: args.data.user_id as number,
        country_code: args.data.country_code as string,
        prefix: args.data.prefix as string,
        is_default: (args.data.is_default as boolean) ?? false,
        is_active: (args.data.is_active as boolean) ?? true,
        created_at: new Date(),
      };
      rows.push(row);
      return row;
    }),
    upsert: jest.fn(
      async (args: {
        where: {
          user_id_country_code_prefix: {
            user_id: number;
            country_code: string;
            prefix: string;
          };
        };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) => {
        const key = args.where.user_id_country_code_prefix;
        const existing = rows.find(
          (row) =>
            row.user_id === key.user_id &&
            row.country_code === key.country_code &&
            row.prefix === key.prefix,
        );
        if (existing) {
          Object.assign(existing, args.update);
          return existing;
        }

        const row: PrefixRow = {
          prefix_id: nextId++,
          user_id: args.create.user_id as number,
          country_code: args.create.country_code as string,
          prefix: args.create.prefix as string,
          is_default: (args.create.is_default as boolean) ?? false,
          is_active: (args.create.is_active as boolean) ?? true,
          created_at: new Date(),
        };
        rows.push(row);
        return row;
      },
    ),
    updateMany: jest.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      // Supports the two shapes this service uses: plain equality and `in`.
      const matches = (row: PrefixRow, key: string, value: unknown): boolean => {
        if (Array.isArray(value)) return value.includes(row[key as keyof PrefixRow]);
        if (value !== null && typeof value === 'object' && Array.isArray((value as { in?: unknown[] }).in)) {
          return ((value as { in: unknown[] }).in).includes(row[key as keyof PrefixRow]);
        }
        return row[key as keyof PrefixRow] === value;
      };

      const matched = rows.filter((row) =>
        Object.entries(args.where).every(([key, value]) => matches(row, key, value)),
      );
      for (const row of matched) Object.assign(row, args.data);
      return { count: matched.length };
    }),
  };

  interface FakePrisma {
    blockedPrefix: {
      findMany: jest.Mock;
      create: jest.Mock;
      upsert: jest.Mock;
      updateMany: jest.Mock;
    };
    $transaction: jest.Mock;
  }

  // Typed explicitly because `$transaction` refers back to this object, which
  // TypeScript cannot infer through without an annotation.
  const prisma: FakePrisma = {
    blockedPrefix: delegate,
    $transaction: jest.fn(async (fn: (tx: FakePrisma) => Promise<unknown>) => fn(prisma)),
  };

  const service = new BlockedPrefixService(prisma as unknown as PrismaService);
  return { service, rows, delegate, prisma };
}

const USER = 7;
const OTHER_USER = 8;

describe('BlockedPrefixService (Spec 007 RF-1, RF-6, RF-7, RF-8, RF-14)', () => {
  describe('addPrefix (RF-1, RF-6, RF-7, RF-8)', () => {
    it('stores a validated prefix for the user (RF-1)', async () => {
      const { service, rows } = harness();

      await service.addPrefix(USER, 'PE', '14');

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ user_id: USER, country_code: 'PE', prefix: '14' });
    });

    it('normalizes input before storing (RF-4)', async () => {
      const { service, rows } = harness();

      await service.addPrefix(USER, 'pe', '1-4');

      expect(rows[0]).toMatchObject({ country_code: 'PE', prefix: '14' });
    });

    it('rejects a country-block prefix (RF-3)', async () => {
      const { service, rows } = harness();

      await expect(service.addPrefix(USER, 'PE', '51')).rejects.toThrow(/país completo/i);
      expect(rows).toHaveLength(0);
    });

    it('rejects an exact duplicate (RF-6)', async () => {
      const { service, rows } = harness();
      await service.addPrefix(USER, 'PE', '14');

      await expect(service.addPrefix(USER, 'PE', '14')).rejects.toThrow(/ya est[aá]/i);
      expect(rows).toHaveLength(1);
    });

    it('reactivates a previously deleted prefix instead of failing on the unique key (RF-14)', async () => {
      const { service, rows } = harness();
      const first = await service.addPrefix(USER, 'PE', '14');
      await service.deletePrefix(USER, first.prefix.prefixId);

      const again = await service.addPrefix(USER, 'PE', '14');

      // Same row, re-activated: deleting only set is_active = false, so the
      // unique (user, country, prefix) slot was still occupied.
      expect(again.prefix.prefixId).toBe(first.prefix.prefixId);
      expect(rows).toHaveLength(1);
      expect(rows[0].is_active).toBe(true);
      expect(await service.listPrefixes(USER)).toHaveLength(1);
    });

    it('reactivates a subsumed prefix once its broader rule is deleted (RF-14)', async () => {
      const { service, rows } = harness();
      await service.addPrefix(USER, 'PE', '14');
      const broad = await service.addPrefix(USER, 'PE', '1');
      await service.deletePrefix(USER, broad.prefix.prefixId);

      await service.addPrefix(USER, 'PE', '14');

      expect(rows).toHaveLength(2);
      expect((await service.listPrefixes(USER)).map((entry) => entry.prefix)).toEqual(['14']);
    });

    it('rejects a narrower prefix already covered by a shorter one (RF-7)', async () => {
      const { service, rows } = harness();
      await service.addPrefix(USER, 'PE', '1');

      await expect(service.addPrefix(USER, 'PE', '14')).rejects.toThrow(/redundante/i);
      expect(rows).toHaveLength(1);
    });

    it('replaces subsumed narrower prefixes with a broader one (RF-8)', async () => {
      const { service, rows } = harness();
      // Siblings, not nested: "14" already covers "1444", so that pair would be
      // rejected as redundant under RF-7 instead of demonstrating RF-8.
      await service.addPrefix(USER, 'PE', '14');
      await service.addPrefix(USER, 'PE', '15');
      expect(rows).toHaveLength(2);

      const result = await service.addPrefix(USER, 'PE', '1');

      // The narrower rows are deactivated, not deleted, so a concurrent read
      // mid-transaction can still resolve them; the broad rule replaces them.
      expect(result.subsumedIds).toHaveLength(2);
      const active = await service.listPrefixes(USER);
      expect(active.map((entry) => entry.prefix).sort()).toEqual(['1']);
    });

    it('performs the replace atomically (RF-14)', async () => {
      const { service, prisma } = harness();
      await service.addPrefix(USER, 'PE', '14');

      await service.addPrefix(USER, 'PE', '1');

      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('does not let one user rule affect another (RF-1)', async () => {
      const { service } = harness();
      await service.addPrefix(USER, 'PE', '14');

      // Same digits, different owner: entirely separate rule sets.
      await expect(service.addPrefix(OTHER_USER, 'PE', '14')).resolves.toBeDefined();
    });

    it('does not let one country rule make another redundant (RF-5)', async () => {
      const { service } = harness();
      // A US prefix cannot make a Peruvian one redundant: the country calling
      // code is part of the evaluation key. "800" is used rather than "1"
      // because "1" *is* the US calling code and would be refused under RF-3.
      await service.addPrefix(USER, 'US', '800');

      await expect(service.addPrefix(USER, 'PE', '14')).resolves.toBeDefined();
    });
  });

  describe('listPrefixes (RF-13, RF-15)', () => {
    it('returns only the user active prefixes', async () => {
      const { service } = harness();
      await service.addPrefix(USER, 'PE', '14');
      await service.addPrefix(USER, 'PE', '15');
      await service.addPrefix(USER, 'US', '800');
      await service.addPrefix(OTHER_USER, 'PE', '55');

      const list = await service.listPrefixes(USER);

      expect(list).toHaveLength(3);
    });

    it('omits deactivated subsumed prefixes', async () => {
      const { service } = harness();
      await service.addPrefix(USER, 'PE', '14');
      await service.addPrefix(USER, 'PE', '1');

      const list = await service.listPrefixes(USER);

      expect(list.map((entry) => entry.prefix)).toEqual(['1']);
    });

    it('returns an empty list for a user with no rules', async () => {
      const { service } = harness();

      expect(await service.listPrefixes(USER)).toEqual([]);
    });
  });

  describe('deletePrefix (RF-14, RF-17)', () => {
    it('deactivates the user prefix', async () => {
      const { service, rows } = harness();
      const { prefix: created } = await service.addPrefix(USER, 'PE', '14');

      const deleted = await service.deletePrefix(USER, created.prefixId);

      expect(deleted).toBe(true);
      expect(rows[0].is_active).toBe(false);
    });

    it('refuses to delete another user prefix (RF-14)', async () => {
      const { service, rows } = harness();
      const { prefix: created } = await service.addPrefix(USER, 'PE', '14');

      const deleted = await service.deletePrefix(OTHER_USER, created.prefixId);

      expect(deleted).toBe(false);
      expect(rows[0].is_active).toBe(true);
    });

    it('reports false for an unknown id rather than throwing', async () => {
      const { service } = harness();

      expect(await service.deletePrefix(USER, 999)).toBe(false);
    });

    it('makes the range permitted again immediately (edge case)', async () => {
      const { service } = harness();
      const { prefix: created } = await service.addPrefix(USER, 'PE', '14');

      await service.deletePrefix(USER, created.prefixId);

      expect(await service.listPrefixes(USER)).toEqual([]);
    });
  });
});