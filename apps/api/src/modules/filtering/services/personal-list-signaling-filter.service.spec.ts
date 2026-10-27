import { PrismaService } from '../../../prisma/prisma.service';
import type { PersonalListKind } from '@moshimoshi/shared';
import type { PersonalListService } from './personal-list.service';
import {
  BLOCKED_BLACKLIST_STATUS,
  PersonalListSignalingFilterService,
} from './personal-list-signaling-filter.service';

const USER = 7;
const CALL_ID = 42;
const ORIGIN = '+51149876543';

type Membership = Partial<Record<PersonalListKind, boolean | Error>>;

function harness(options: { membership?: Membership } = {}) {
  const calls: PersonalListKind[] = [];
  const updates: Array<{ data: Record<string, unknown> }> = [];
  const membershipSpec = options.membership ?? {};

  const personalLists = {
    membership: jest.fn(async (_userId: number, _e164: string, kind: PersonalListKind) => {
      calls.push(kind);
      const result = membershipSpec[kind];
      if (result instanceof Error) {
        throw result;
      }
      return result === true;
    }),
  };

  const prisma = {
    call: {
      update: jest.fn(async (args: { data: Record<string, unknown> }) => {
        updates.push({ data: args.data });
        return args;
      }),
    },
  };

  const service = new PersonalListSignalingFilterService(
    prisma as unknown as PrismaService,
    personalLists as unknown as PersonalListService,
  );

  return { service, prisma, personalLists, updates, calls };
}

describe('PersonalListSignalingFilterService (Spec 015 RF-14, RF-17, RF-18)', () => {
  describe('decision (RF-14, RF-18)', () => {
    it('routes a whitelisted number to the direct-ring path', async () => {
      const { service } = harness({ membership: { ALLOW: true } });

      expect(await service.evaluate(USER, ORIGIN)).toEqual({ verdict: 'ALLOW' });
    });

    it('rejects a blacklisted number', async () => {
      const { service } = harness({ membership: { BLOCK: true } });

      expect(await service.evaluate(USER, ORIGIN)).toEqual({ verdict: 'BLOCK' });
    });

    it('lets the whitelist win even when the number is also blocklisted (RF-14, RF-18)', async () => {
      const { service, calls } = harness({
        membership: { ALLOW: true, BLOCK: true },
      });

      expect(await service.evaluate(USER, ORIGIN)).toEqual({ verdict: 'ALLOW' });
      expect(calls).toEqual(['ALLOW']);
    });

    it('returns no verdict when the number is in neither list', async () => {
      const { service } = harness();

      expect(await service.evaluate(USER, ORIGIN)).toEqual({ verdict: null });
    });

    it('does not consult the lists for an anonymous origin (Spec 004 RF-4)', async () => {
      const { service, personalLists } = harness({
        membership: { ALLOW: true },
      });

      expect(await service.evaluate(USER, 'ANONYMOUS')).toEqual({ verdict: null });
      expect(personalLists.membership).not.toHaveBeenCalled();
    });

    it('fails open when the per-user key cannot be derived or the lookup fails', async () => {
      const { service } = harness({
        membership: { ALLOW: new Error('LIST_HASH_SECRET missing') },
      });

      expect(await service.evaluate(USER, ORIGIN)).toEqual({ verdict: null });
    });
  });

  describe('recording the verdict (RF-17)', () => {
    it('records BLOCKED_BLACKLIST with a zero duration', async () => {
      const { service, updates } = harness({ membership: { BLOCK: true } });
      const decision = await service.evaluate(USER, ORIGIN);

      await service.record(CALL_ID, decision);

      expect(updates).toHaveLength(1);
      expect(updates[0].data).toMatchObject({
        final_status: BLOCKED_BLACKLIST_STATUS,
        duration_seconds: 0,
      });
      expect(updates[0].data.ended_at).toBeInstanceOf(Date);
    });

    it('writes nothing for an allow verdict', async () => {
      const { service, updates } = harness({ membership: { ALLOW: true } });
      const decision = await service.evaluate(USER, ORIGIN);

      await service.record(CALL_ID, decision);

      expect(updates).toHaveLength(0);
    });

    it('writes nothing when the call id is unknown', async () => {
      const { service, updates } = harness({ membership: { BLOCK: true } });
      const decision = await service.evaluate(USER, ORIGIN);

      await service.record(undefined, decision);

      expect(updates).toHaveLength(0);
    });

    it('does not throw when the write fails (RF-17 best effort)', async () => {
      const { service, prisma } = harness({ membership: { BLOCK: true } });
      const decision = await service.evaluate(USER, ORIGIN);
      (prisma.call.update as jest.Mock).mockRejectedValueOnce(new Error('db down'));

      await expect(service.record(CALL_ID, decision)).resolves.toBeUndefined();
    });
  });
});
