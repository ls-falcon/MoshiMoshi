import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import {
  derivePersonalListKey,
  hashListedNumber,
  PERSONAL_LIST_ERROR_MESSAGES,
} from '@moshimoshi/shared';
import type { PersonalListKind } from '@moshimoshi/shared';

import type { PrismaService } from '../../../prisma/prisma.service';
import { PersonalListService } from './personal-list.service';

const SECRET = 'unit-test-list-secret';
const USER_ID = 7;
const KEY = derivePersonalListKey(SECRET, USER_ID);

interface Row {
  membership_id: number;
  user_id: number;
  list_type: PersonalListKind;
  number_hash: string;
  created_at: Date;
}

/** Minimal Prisma double: only the queries the service issues. */
class FakePrisma {
  rows: Row[] = [];
  nextId = 1;
  transactions = 0;

  listMembership = {
    findMany: async (args: { where: { user_id: number } }): Promise<Row[]> =>
      this.rows
        .filter((row) => row.user_id === args.where.user_id)
        .map((row) => ({ ...row })),

    findUnique: async (args: {
      where: { user_id_number_hash: { user_id: number; number_hash: string } };
    }): Promise<{ list_type: PersonalListKind } | null> => {
      const { user_id, number_hash } = args.where.user_id_number_hash;
      const row = this.rows.find(
        (candidate) =>
          candidate.user_id === user_id && candidate.number_hash === number_hash,
      );
      return row ? { list_type: row.list_type } : null;
    },

    upsert: async (args: {
      where: { user_id_number_hash: { user_id: number; number_hash: string } };
      create: { user_id: number; list_type: PersonalListKind; number_hash: string };
      update: { list_type: PersonalListKind };
    }): Promise<Row> => {
      const { user_id, number_hash } = args.where.user_id_number_hash;
      const existing = this.rows.find(
        (row) => row.user_id === user_id && row.number_hash === number_hash,
      );
      if (existing) {
        existing.list_type = args.update.list_type;
        return { ...existing };
      }
      const row: Row = {
        membership_id: this.nextId++,
        user_id: args.create.user_id,
        list_type: args.create.list_type,
        number_hash: args.create.number_hash,
        created_at: new Date(),
      };
      this.rows.push(row);
      return { ...row };
    },

    deleteMany: async (args: {
      where: { user_id: number; number_hash: string; list_type: PersonalListKind };
    }): Promise<{ count: number }> => {
      const before = this.rows.length;
      this.rows = this.rows.filter(
        (row) =>
          !(
            row.user_id === args.where.user_id &&
            row.number_hash === args.where.number_hash &&
            row.list_type === args.where.list_type
          ),
      );
      return { count: before - this.rows.length };
    },
  };

  $transaction = async <T>(fn: (tx: FakePrisma) => Promise<T>): Promise<T> => {
    this.transactions += 1;
    return fn(this);
  };
}

function configWith(secret: string | undefined): ConfigService {
  return {
    get: (key: string) => (key === 'LIST_HASH_SECRET' ? secret : undefined),
  } as unknown as ConfigService;
}

function build(secret: string | undefined = SECRET) {
  const prisma = new FakePrisma();
  const service = new PersonalListService(
    prisma as unknown as PrismaService,
    configWith(secret),
  );
  return { prisma, service };
}

function hashOf(e164: string): string {
  return hashListedNumber(KEY, e164);
}

describe('PersonalListService (Spec 015 RF-1, RF-11 through RF-13, RF-24)', () => {
  describe('key delivery', () => {
    it('derives the per-user key and never returns the master secret', () => {
      const { service } = build();

      const key = service.keyForUser(USER_ID);

      expect(key).toBe(KEY);
      expect(key).toMatch(/^[0-9a-f]{64}$/);
      expect(key).not.toContain(SECRET);
      expect(service.keyForUser(USER_ID + 1)).not.toBe(key);
    });

    it('fails closed when the master secret is absent', () => {
      const { service } = build('');

      expect(() => service.keyForUser(USER_ID)).toThrow(ServiceUnavailableException);
    });
  });

  describe('sync', () => {
    it('stores only the hash, and repeats the same delta without effect (RF-11, RF-12)', async () => {
      const { prisma, service } = build();
      const hash = hashOf('+51999999999');

      const first = await service.sync(USER_ID, [
        { listType: 'ALLOW', action: 'ADD', numberHash: hash },
      ]);
      const createdAt = prisma.rows[0].created_at;

      const second = await service.sync(USER_ID, [
        { listType: 'ALLOW', action: 'ADD', numberHash: hash },
      ]);

      expect(first).toEqual({ applied: 1, entries: { ALLOW: 1, BLOCK: 0 } });
      expect(second).toEqual(first);
      expect(prisma.rows).toHaveLength(1);
      expect(prisma.rows[0].created_at).toBe(createdAt);
      expect(JSON.stringify(prisma.rows)).not.toContain('+51999999999');
    });

    it('moves a number between lists without creating a second row (RF-7)', async () => {
      const { prisma, service } = build();
      const hash = hashOf('+51999999999');

      await service.sync(USER_ID, [
        { listType: 'ALLOW', action: 'ADD', numberHash: hash },
      ]);
      const result = await service.sync(USER_ID, [
        { listType: 'BLOCK', action: 'ADD', numberHash: hash },
      ]);

      expect(result.entries).toEqual({ ALLOW: 0, BLOCK: 1 });
      expect(prisma.rows).toHaveLength(1);
      expect(prisma.rows[0].list_type).toBe('BLOCK');
    });

    it('removes an entry and treats a repeated removal as a no-op', async () => {
      const { prisma, service } = build();
      const hash = hashOf('+51999999999');

      await service.sync(USER_ID, [
        { listType: 'ALLOW', action: 'ADD', numberHash: hash },
      ]);
      const remove = [{ listType: 'ALLOW' as const, action: 'REMOVE' as const, numberHash: hash }];

      await service.sync(USER_ID, remove);
      const second = await service.sync(USER_ID, remove);

      expect(second.entries).toEqual({ ALLOW: 0, BLOCK: 0 });
      expect(prisma.rows).toHaveLength(0);
    });

    it('rejects an addition beyond the cap with the Spanish message, writing nothing (RF-1)', async () => {
      const { prisma, service } = build();
      prisma.rows = Array.from({ length: 1000 }, (_, index) => ({
        membership_id: index + 1,
        user_id: USER_ID,
        list_type: 'ALLOW' as const,
        number_hash: hashOf(`+519999${String(index).padStart(4, '0')}`),
        created_at: new Date(),
      }));
      prisma.nextId = 1001;

      const attempt = service.sync(USER_ID, [
        {
          listType: 'ALLOW',
          action: 'ADD',
          numberHash: hashOf('+51888888888'),
        },
      ]);

      await expect(attempt).rejects.toThrow(BadRequestException);
      await expect(attempt).rejects.toThrow(PERSONAL_LIST_ERROR_MESSAGES.LIST_FULL);
      expect(prisma.transactions).toBe(0);
      expect(prisma.rows).toHaveLength(1000);
    });

    it('judges the cap by the final state, so a removal can make room in one batch (RF-1)', async () => {
      const { prisma, service } = build();
      prisma.rows = Array.from({ length: 1000 }, (_, index) => ({
        membership_id: index + 1,
        user_id: USER_ID,
        list_type: 'ALLOW' as const,
        number_hash: hashOf(`+519999${String(index).padStart(4, '0')}`),
        created_at: new Date(),
      }));
      prisma.nextId = 1001;
      const removedHash = prisma.rows[0].number_hash;

      const result = await service.sync(USER_ID, [
        { listType: 'ALLOW', action: 'REMOVE', numberHash: removedHash },
        {
          listType: 'ALLOW',
          action: 'ADD',
          numberHash: hashOf('+51888888888'),
        },
      ]);

      expect(result.entries.ALLOW).toBe(1000);
      expect(prisma.rows).toHaveLength(1000);
    });
  });

  describe('membership lookup (Task 4)', () => {
    it('answers from the keyed hash without ever storing the number', async () => {
      const { service } = build();
      await service.sync(USER_ID, [
        { listType: 'ALLOW', action: 'ADD', numberHash: hashOf('+51999999999') },
      ]);

      await expect(service.membership(USER_ID, '+51999999999', 'ALLOW')).resolves.toBe(
        true,
      );
      await expect(service.membership(USER_ID, '+51999999999', 'BLOCK')).resolves.toBe(
        false,
      );
      await expect(service.membership(USER_ID, '+51888888888', 'ALLOW')).resolves.toBe(
        false,
      );
    });
  });
});
