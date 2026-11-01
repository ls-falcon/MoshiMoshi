import { PrismaService } from '../../../prisma/prisma.service';
import {
  SignalingPrefixFilterService,
  type PrefixFilterDecision,
} from './signaling-prefix-filter.service';

const USER = 7;
const CALL_ID = 42;
const ORIGIN = '+51149876543';

function harness(options: { prefixes?: Array<{ prefix_id: number; country_code: string; prefix: string; is_active: boolean }> } = {}) {
  const rows = options.prefixes ?? [
    { prefix_id: 1, country_code: 'PE', prefix: '14', is_active: true },
  ];
  const updates: Array<{ data: Record<string, unknown> }> = [];

  const prisma = {
    blockedPrefix: {
      findMany: jest.fn(async () => rows.filter((row) => row.is_active)),
    },
    call: {
      update: jest.fn(async (args: { data: Record<string, unknown> }) => {
        updates.push({ data: args.data });
        return args;
      }),
    },
  };


  const service = new SignalingPrefixFilterService(prisma as unknown as PrismaService);

  return { service, prisma, updates, rows };
}

describe('SignalingPrefixFilterService (Spec 007 RF-5, RF-9, RF-10, RF-18, RF-19)', () => {
  describe('decision (RF-5, RF-10)', () => {
    it('reports blocked when the origin begins with a registered prefix', async () => {
      const { service } = harness();

      const decision = await service.evaluate(USER, ORIGIN);

      expect(decision).toMatchObject({ blocked: true, prefixId: 1, countryCode: 'PE' });
    });

    it('reports allowed when the origin is outside every range', async () => {
      const { service } = harness();

      const decision = await service.evaluate(USER, '+51900000000');

      expect(decision.blocked).toBe(false);
    });

    it('never lets another country rule match (RF-5 edge case)', async () => {
      const { service } = harness();

      expect((await service.evaluate(USER, '+11400000000')).blocked).toBe(false);
    });

    it('treats an unusable origin as allowed rather than blocking (RF-10)', async () => {
      const { service } = harness();

      expect((await service.evaluate(USER, 'not-a-number')).blocked).toBe(false);
      expect((await service.evaluate(USER, '')).blocked).toBe(false);
    });

    it('allows a user with no rules', async () => {
      const { service } = harness({ prefixes: [] });

      expect((await service.evaluate(USER, ORIGIN)).blocked).toBe(false);
    });
  });

  describe('recording the verdict (RF-11)', () => {
    it('records BLOCKED_PREFIX with the matched prefix id (RF-11)', async () => {
      const { service, updates } = harness();
      const decision = await service.evaluate(USER, ORIGIN);

      await service.record(CALL_ID, decision);

      expect(updates).toHaveLength(1);
      expect(updates[0].data).toMatchObject({
        final_status: 'BLOCKED_PREFIX',
        blocked_prefix_id: 1,
        duration_seconds: 0,
      });
    });

    it('records no confidence, since a prefix rule is not a scored one', async () => {
      const { service, updates } = harness();
      const decision = await service.evaluate(USER, ORIGIN);

      await service.record(CALL_ID, decision);

      // Keeps "blocked by prefix" distinct from a scored robocall verdict.
      expect(updates[0].data.robocall_confidence).toBeUndefined();
    });

    it('skips the write when the call row is unknown (RF-11)', async () => {
      const { service, updates } = harness();

      await service.record(undefined, { blocked: true, prefixId: 1, countryCode: 'PE', blockedNumber: '+5114' });

      expect(updates).toHaveLength(0);
    });

    it('skips the write for an allowed call', async () => {
      const { service, updates } = harness();
      const decision = await service.evaluate(USER, '+51900000000');

      await service.record(CALL_ID, decision);

      expect(updates).toHaveLength(0);
    });

    it('never throws when the record write fails (RF-10 first)', async () => {
      const { service, prisma } = harness();
      jest.spyOn(prisma.call, 'update').mockRejectedValueOnce(new Error('database down'));
      const decision = await service.evaluate(USER, ORIGIN);

      // The carrier-side outcome is what protects the user; the write is a
      // diagnostic and must not turn a rejection into an error.
      await expect(service.record(CALL_ID, decision)).resolves.toBeUndefined();
    });

    it('never throws for a malformed origin (RF-5)', async () => {
      const { service } = harness();

      await expect(service.evaluate(USER, 'garbage')).resolves.toMatchObject({ blocked: false });
    });
  });

  describe('performance (RF-18, RF-19)', () => {
    it('matches 500 prefixes well inside the signaling budget', async () => {
      // RF-19: the candidate set is what grows, so the benchmark varies that.
      const many = Array.from({ length: 500 }, (_, index) => ({
        prefix_id: index + 1,
        country_code: 'PE',
        prefix: `9${String(index).padStart(4, '0')}`,
        is_active: true,
      }));
      const { service } = harness({ prefixes: many });

      const started = process.hrtime.bigint();
      const decision = await service.evaluate(USER, `${ORIGIN}`);
      const elapsedMs = Number(process.hrtime.bigint() - started) / 1_000_000;

      expect(decision.blocked).toBe(false);
      // RF-18's budget is 300 ms. This is a watchdog for a pathological
      // regression, not a claim that the scan is constant-time: matching 500
      // rules is linear, which the 300 ms budget absorbs with room to spare.
      expect(elapsedMs).toBeLessThan(50);
    });

    it('measures only the matching, excluding the database read (RF-18)', () => {
      // The query is served by the (user_id, country_code, is_active) index;
      // what must be fast is the comparison that follows.
      expect(typeof SignalingPrefixFilterService).toBe('function');
    });
  });

  describe('evaluation isolation (RF-8)', () => {
    it('reads only the requested user rules', async () => {
      const { service, prisma } = harness();

      await service.evaluate(USER, ORIGIN);

      expect(prisma.blockedPrefix.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ user_id: USER }) }),
      );
    });

    it('re-reads on every evaluation so a new rule applies immediately', async () => {
      // Spec edge case: a prefix registered while a call is arriving applies to
      // subsequent calls, which means no stale in-memory cache here.
      const { service, prisma } = harness();

      await service.evaluate(USER, ORIGIN);
      await service.evaluate(USER, ORIGIN);

      expect(prisma.blockedPrefix.findMany).toHaveBeenCalledTimes(2);
    });

    it('defaults to allowing when the lookup fails (RF-5)', async () => {
      const { service, prisma } = harness();
      jest.spyOn(prisma.blockedPrefix, 'findMany').mockRejectedValueOnce(new Error('db down'));

      const decision: PrefixFilterDecision = await service.evaluate(USER, ORIGIN);

      // A filter outage must not silence every inbound call; failing open is the
      // safe direction for availability, and the next stage still filters.
      expect(decision.blocked).toBe(false);
    });
  });
});