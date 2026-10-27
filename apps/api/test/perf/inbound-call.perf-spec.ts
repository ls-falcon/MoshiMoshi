import type { ParsedCallEvent } from '../../src/modules/telephony/services/call-event-parser.service';
import { InboundCallService } from '../../src/modules/telephony/services/inbound-call.service';
import { TelnyxCallControlService } from '../../src/modules/telephony/services/telnyx-call-control.service';
import { PrismaService } from '../../src/prisma/prisma.service';

/**
 * Spec 004 Task 5 / RF-6, RF-14 — ingestion latency against a *real* PostgreSQL
 * server. Opt-in: skipped unless `PERF_DATABASE_URL` points at a migrated
 * database, so the ordinary unit/e2e suites never need a live database.
 *
 * Why this exists separately from the in-memory unit test: the 50ms figure is a
 * database claim, and the in-memory double cannot validate it (it measures only
 * that the service adds no algorithmic overhead). This suite exercises the real
 * round trips — existence check, recipient lookup, insert — against PostgreSQL 16.
 *
 * Run with:
 *   PERF_DATABASE_URL=postgresql://user:pass@localhost:5432/moshimoshi_perf \
 *     pnpm --filter @moshimoshi/api test:perf
 *
 * Point it at a scratch database: the suite truncates its own rows between
 * iterations but does not drop the schema.
 */

const PERF_DATABASE_URL = process.env.PERF_DATABASE_URL;
const describeIfPerf = PERF_DATABASE_URL ? describe : describe.skip;

const WARMUP_ITERATIONS = 10;
const MEASURED_ITERATIONS = 200;

/**
 * Budget from the task: the DB portion of ingestion stays under 50ms, well
 * inside the 300ms normative budget (AGENTS.md §8). Asserted on p95 rather than
 * every sample so a single GC pause or scheduler hiccup on a loaded machine does
 * not fail the suite, while a genuine per-query regression still does.
 */
const P95_BUDGET_MS = 50;

const ORIGIN = '+51999999999';

function event(callControlId: string): ParsedCallEvent {
  return {
    eventType: 'call.initiated',
    supported: true,
    callControlId,
    originNumber: ORIGIN,
    destinationNumber: '', // resolved to the seeded recipient below
    direction: 'incoming',
    startedAt: new Date(),
  };
}

/** p-th percentile of a numeric sample, using nearest-rank. */
function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.max(0, Math.min(sorted.length - 1, rank - 1))];
}

describeIfPerf('Spec 004 ingestion latency against PostgreSQL', () => {
  let prisma: PrismaService;
  let service: InboundCallService;
  let userId: number;
  let poolNumberId: number;
  let destinationNumber: string;

  beforeAll(async () => {
    prisma = new PrismaService({ datasourceUrl: PERF_DATABASE_URL as string });
    await prisma.$connect();

    // A real Telnyx reject is not what this measures, and calling out would make
    // the timing meaningless; a no-op keeps the destination-rejection branch out
    // of the hot path (every measured call has an active recipient).
    service = new InboundCallService(prisma, {
      rejectCall: async () => undefined,
    } as unknown as TelnyxCallControlService);

    // Every unique-constrained column gets a run-scoped value. Reusing a fixed
    // number made the suite pass once and then fail with P2002 on every rerun,
    // which is the worst possible shape for a benchmark nobody looks at daily.
    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-12);

    const user = await prisma.user.create({
      data: {
        email: `perf-${suffix}@example.com`,
        password_hash: '$argon2id$v=19$perf$not-a-real-hash',
        destination_personal_number: `+5199${suffix.slice(-8)}`,
      },
    });
    userId = user.user_id;

    const pool = await prisma.virtualNumberPool.create({
      data: { phone_number: `+1800${suffix}`, is_assigned: false },
    });
    poolNumberId = pool.number_id;
    destinationNumber = pool.phone_number;

    await prisma.user.update({
      where: { user_id: userId },
      data: { telnyx_number: destinationNumber, is_verified: true },
    });
  });

  afterAll(async () => {
    if (prisma) {
      // Full cleanup, so the scratch database stays reusable and repeated runs
      // measure against an equally-sized table each time.
      await prisma.call.deleteMany({ where: { user_id: userId } });
      await prisma.virtualNumberPool.deleteMany({ where: { number_id: poolNumberId } });
      await prisma.user.deleteMany({ where: { user_id: userId } });
      await prisma.$disconnect();
    }
  });

  it(`ingests a call in under ${P95_BUDGET_MS}ms at p95 (RF-6, RF-14)`, async () => {
    const runOne = async (callControlId: string) => {
      const parsed = { ...event(callControlId), destinationNumber };
      const start = process.hrtime.bigint();
      await service.handleInitiatedCall(parsed);
      return Number(process.hrtime.bigint() - start) / 1_000_000;
    };

    for (let i = 0; i < WARMUP_ITERATIONS; i += 1) {
      await runOne(`perf-warmup-${i}`);
    }

    const samples: number[] = [];
    for (let i = 0; i < MEASURED_ITERATIONS; i += 1) {
      samples.push(await runOne(`perf-measured-${i}`));
    }

    const p50 = percentile(samples, 50);
    const p95 = percentile(samples, 95);

    // Reported whether or not the assertion holds, so a failure is diagnosable.
    // eslint-disable-next-line no-console -- intentional benchmark output
    console.log(
      `[perf] ingestion ms — p50=${p50.toFixed(2)} p95=${p95.toFixed(2)} ` +
        `max=${Math.max(...samples).toFixed(2)} over ${MEASURED_ITERATIONS} calls`,
    );

    expect(p95).toBeLessThan(P95_BUDGET_MS);
  });
});