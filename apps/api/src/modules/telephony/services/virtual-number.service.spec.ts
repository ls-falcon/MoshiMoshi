import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../../../prisma/prisma.service';
import {
  VirtualNumberService,
  NO_VIRTUAL_NUMBER_AVAILABLE_MESSAGE,
  VIRTUAL_NUMBER_ALREADY_ASSIGNED_MESSAGE,
  VIRTUAL_NUMBER_CLAIM_RACE_MESSAGE,
  type VirtualNumberStore,
} from './virtual-number.service';

type UserRow = { user_id: number; telnyx_number: string | null };
type PoolRow = {
  number_id: number;
  phone_number: string;
  is_assigned: boolean;
  assigned_at: Date | null;
  assigned_to_user_id: number | null;
};

/**
 * Minimal in-memory stand-in for the two Prisma delegates the allocator uses.
 * Like the registration double it cannot prove the database's unique indexes,
 * which is exactly what the migration and this CAS behaviour complement.
 */
class FakePrisma {
  users: UserRow[] = [];
  pool: PoolRow[] = [];
  private nextPoolId = 1;

  seedUser(overrides: Partial<UserRow> = {}): UserRow {
    const user: UserRow = { user_id: this.users.length + 1, telnyx_number: null, ...overrides };
    this.users.push(user);
    return user;
  }

  addPoolNumber(phoneNumber: string): PoolRow {
    const row: PoolRow = {
      number_id: this.nextPoolId++,
      phone_number: phoneNumber,
      is_assigned: false,
      assigned_at: null,
      assigned_to_user_id: null,
    };
    this.pool.push(row);
    return row;
  }

  user = {
    findFirst: jest.fn(async (args: { where: { user_id: number } }) => {
      return this.users.find((user) => user.user_id === args.where.user_id) ?? null;
    }),
    update: jest.fn(
      async (args: { where: { user_id: number }; data: Partial<UserRow> }) => {
        const user = this.users.find((candidate) => candidate.user_id === args.where.user_id);
        if (!user) throw new Error('user not found');
        Object.assign(user, args.data);
        return user;
      },
    ),
  };

  virtualNumberPool = {
    findFirst: jest.fn(async (args: { where: { is_assigned?: boolean } }) => {
      if (args.where.is_assigned === false) {
        return this.pool.find((row) => !row.is_assigned) ?? null;
      }
      return this.pool[0] ?? null;
    }),
    updateMany: jest.fn(
      async (args: {
        where: { number_id?: number; is_assigned?: boolean; assigned_to_user_id?: number | null };
        data: Partial<PoolRow>;
      }) => {
        const { where } = args;
        // Matches the predicates the service actually issues: the allocator
        // compares-and-sets on `number_id`, and the release path selects by owner.
        const target = this.pool.find((row) => {
          if (where.number_id !== undefined && row.number_id !== where.number_id) return false;
          if (where.is_assigned !== undefined && row.is_assigned !== where.is_assigned) {
            return false;
          }
          if (
            where.assigned_to_user_id !== undefined &&
            row.assigned_to_user_id !== where.assigned_to_user_id
          ) {
            return false;
          }
          return true;
        });
        if (!target) return { count: 0 };
        Object.assign(target, args.data);
        return { count: 1 };
      },
    ),
  };
}

function makeService(prisma: FakePrisma): VirtualNumberService {
  return new VirtualNumberService(prisma as unknown as PrismaService);
}

describe('VirtualNumberService.assignVirtualNumberToUser (Spec 004 RF-1, RF-2)', () => {
  let prisma: FakePrisma;
  let service: VirtualNumberService;

  beforeEach(() => {
    prisma = new FakePrisma();
    service = makeService(prisma);
  });

  it('assigns an available inventory number to the user (RF-1)', async () => {
    const user = prisma.seedUser();
    prisma.addPoolNumber('+18005550100');

    const assigned = await service.assignVirtualNumberToUser(user.user_id);

    expect(assigned).toBe('+18005550100');
    expect(user.telnyx_number).toBe('+18005550100');
  });

  it('marks the inventory row assigned to that user only (RF-1, RF-2)', async () => {
    const user = prisma.seedUser();
    prisma.addPoolNumber('+18005550100');

    await service.assignVirtualNumberToUser(user.user_id);

    expect(prisma.pool[0].is_assigned).toBe(true);
    expect(prisma.pool[0].assigned_to_user_id).toBe(user.user_id);
    expect(prisma.pool[0].assigned_at).toBeInstanceOf(Date);
  });

  it('skips rows already assigned to someone else (RF-1)', async () => {
    const user = prisma.seedUser();
    prisma.addPoolNumber('+18005550100');
    prisma.addPoolNumber('+18005550101');
    prisma.pool[0].is_assigned = true;

    const assigned = await service.assignVirtualNumberToUser(user.user_id);

    expect(assigned).toBe('+18005550101');
    expect(prisma.pool[0].assigned_to_user_id).toBeNull();
  });

  it('refuses a duplicate assignment for a user who already holds a number (RF-2)', async () => {
    const user = prisma.seedUser({ telnyx_number: '+18005550999' });
    prisma.addPoolNumber('+18005550100');

    await expect(service.assignVirtualNumberToUser(user.user_id)).rejects.toThrow(
      ConflictException,
    );
    expect(prisma.pool[0].is_assigned).toBe(false);
  });

  it('reports the duplicate assignment without leaking internal detail (RF-2, RF-17)', async () => {
    const user = prisma.seedUser({ telnyx_number: '+18005550999' });

    await expect(service.assignVirtualNumberToUser(user.user_id)).rejects.toThrow(
      VIRTUAL_NUMBER_ALREADY_ASSIGNED_MESSAGE,
    );
  });

  it('throws a descriptive error when the pool is exhausted (RF-1)', async () => {
    const user = prisma.seedUser();

    await expect(service.assignVirtualNumberToUser(user.user_id)).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(service.assignVirtualNumberToUser(user.user_id)).rejects.toThrow(
      NO_VIRTUAL_NUMBER_AVAILABLE_MESSAGE,
    );
  });

  it('never touches the pool for a user that does not exist', async () => {
    prisma.addPoolNumber('+18005550100');

    await expect(service.assignVirtualNumberToUser(999)).rejects.toThrow(NotFoundException);
    expect(prisma.virtualNumberPool.updateMany).not.toHaveBeenCalled();
  });

  it('treats a lost compare-and-swap as a retryable conflict, not a double assignment', async () => {
    const user = prisma.seedUser();
    prisma.addPoolNumber('+18005550100');
    // Another transaction claims the row between the read and the update.
    prisma.virtualNumberPool.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.assignVirtualNumberToUser(user.user_id)).rejects.toThrow(
      VIRTUAL_NUMBER_CLAIM_RACE_MESSAGE,
    );
    expect(user.telnyx_number).toBeNull();
  });

  it('runs entirely against an injected transaction store when provided (RF-1)', async () => {
    const storeUser: UserRow = { user_id: 7, telnyx_number: null };
    const storePool: PoolRow = {
      number_id: 1,
      phone_number: '+18005550123',
      is_assigned: false,
      assigned_at: null,
      assigned_to_user_id: null,
    };
    const store = {
      user: {
        findFirst: jest.fn().mockResolvedValue(storeUser),
        update: jest.fn(async (args: { data: Partial<UserRow> }) =>
          Object.assign(storeUser, args.data),
        ),
      },
      virtualNumberPool: {
        findFirst: jest.fn().mockResolvedValue(storePool),
        updateMany: jest.fn(async (args: { data: Partial<PoolRow> }) => {
          Object.assign(storePool, args.data);
          return { count: 1 };
        }),
      },
    };

    const assigned = await service.assignVirtualNumberToUser(
      7,
      store as unknown as VirtualNumberStore,
    );

    expect(assigned).toBe('+18005550123');
    expect(storeUser.telnyx_number).toBe('+18005550123');
    // The default Prisma connection must stay untouched when a store is passed.
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
    expect(prisma.virtualNumberPool.findFirst).not.toHaveBeenCalled();
  });

  describe('releaseNumberForUser (pool integrity)', () => {
    it('clears assignment so the number can be handed out again', async () => {
      const user = prisma.seedUser();
      prisma.addPoolNumber('+18005550100');
      await service.assignVirtualNumberToUser(user.user_id);
      expect(prisma.pool[0].is_assigned).toBe(true);

      const released = await service.releaseNumberForUser(user.user_id);

      expect(released).toBe(true);
      expect(prisma.pool[0].is_assigned).toBe(false);
      expect(prisma.pool[0].assigned_to_user_id).toBeNull();
      expect(prisma.pool[0].assigned_at).toBeNull();
    });

    it('lets the released number be claimed by someone else', async () => {
      const first = prisma.seedUser();
      prisma.addPoolNumber('+18005550100');
      await service.assignVirtualNumberToUser(first.user_id);
      await service.releaseNumberForUser(first.user_id);

      const second = prisma.seedUser();
      const reassigned = await service.assignVirtualNumberToUser(second.user_id);

      expect(reassigned).toBe('+18005550100');
      expect(second.telnyx_number).toBe('+18005550100');
    });

    it('reports false when the user held no number', async () => {
      const user = prisma.seedUser();

      expect(await service.releaseNumberForUser(user.user_id)).toBe(false);
    });

    it('cannot free a number that belongs to somebody else', async () => {
      const owner = prisma.seedUser();
      const other = prisma.seedUser();
      prisma.addPoolNumber('+18005550100');
      await service.assignVirtualNumberToUser(owner.user_id);

      await service.releaseNumberForUser(other.user_id);

      expect(prisma.pool[0].is_assigned).toBe(true);
    });
  });
});
