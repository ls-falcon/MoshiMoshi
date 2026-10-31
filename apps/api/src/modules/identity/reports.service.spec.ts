import type { PrismaService } from '../../prisma/prisma.service';
import type { PersonalListService } from '../filtering/services/personal-list.service';
import { ReportsService } from './reports.service';

const USER = 7;
const NUMBER = '+51911111111';

interface Row {
  user_id: number;
  phone_number: string;
  reported_category: string;
  comment: string;
  reported_at: Date;
}

function harness(options: { whitelisted?: boolean } = {}) {
  const reports: Row[] = [];
  const numbers = new Map<string, { category: string; line_type: string | null; total_reports: number; risk_score: number }>();

  const prisma = {
    phoneNumber: {
      upsert: jest.fn(async (args: { where: { phone_number: string } }) => {
        const existing = numbers.get(args.where.phone_number);
        if (existing) {
          return existing;
        }
        const created = {
          category: 'UNIDENTIFIED',
          line_type: null,
          total_reports: 0,
          risk_score: 0,
        };
        numbers.set(args.where.phone_number, created);
        return created;
      }),
      findUnique: jest.fn(async (args: { where: { phone_number: string } }) => {
        const row = numbers.get(args.where.phone_number);
        return row ? { ...row } : null;
      }),
      update: jest.fn(
        async (args: { where: { phone_number: string }; data: Record<string, unknown> }) => {
          Object.assign(numbers.get(args.where.phone_number) ?? {}, args.data);
          return numbers.get(args.where.phone_number);
        },
      ),
    },
    report: {
      findUnique: jest.fn(
        async (args: { where: { user_id_phone_number: { user_id: number; phone_number: string } } }) => {
          const key = args.where.user_id_phone_number;
          return (
            reports.find(
              (row) => row.user_id === key.user_id && row.phone_number === key.phone_number,
            ) ?? null
          );
        },
      ),
      upsert: jest.fn(
        async (args: {
          where: { user_id_phone_number: { user_id: number; phone_number: string } };
          create: Row;
          update: Partial<Row>;
        }) => {
          const key = args.where.user_id_phone_number;
          const existing = reports.find(
            (row) => row.user_id === key.user_id && row.phone_number === key.phone_number,
          );
          if (existing) {
            Object.assign(existing, args.update);
            return existing;
          }
          reports.push({ ...args.create });
          return args.create;
        },
      ),
      findMany: jest.fn(async (args: { where: { phone_number: string; reported_at: { gte: Date } } }) =>
        reports.filter(
          (row) =>
            row.phone_number === args.where.phone_number &&
            row.reported_at >= args.where.reported_at.gte,
        ),
      ),
    },
    user: {
      findUnique: jest.fn(async () => ({
        destination_personal_number: '+51999999999',
        telnyx_number: '+18005550100',
      })),
    },
  };

  const personalLists = {
    membership: jest.fn().mockResolvedValue(options.whitelisted === true),
  };

  const service = new ReportsService(
    prisma as unknown as PrismaService,
    personalLists as unknown as PersonalListService,
  );

  return { service, prisma, personalLists, reports, numbers };
}

/** Adds a report from another account, as the aggregation would see it. */
function seedReport(rows: Row[], userId: number, category: string, at = new Date()) {
  rows.push({
    user_id: userId,
    phone_number: NUMBER,
    reported_category: category,
    comment: '',
    reported_at: at,
  });
}

describe('ReportsService (Spec 023)', () => {
  it('refuses a concealed caller, a whitelisted number and the user’s own number (RF-13, RF-14)', async () => {
    const anonymous = harness();
    await expect(
      anonymous.service.submit(USER, 'ANONYMOUS', 'PHISHING_SCAM'),
    ).resolves.toEqual({ ok: false, reason: 'anonymous' });

    const whitelisted = harness({ whitelisted: true });
    await expect(
      whitelisted.service.submit(USER, NUMBER, 'PHISHING_SCAM'),
    ).resolves.toEqual({ ok: false, reason: 'whitelisted' });

    const own = harness();
    await expect(
      own.service.submit(USER, '+51999999999', 'PHISHING_SCAM'),
    ).resolves.toEqual({ ok: false, reason: 'own_number' });
  });

  it('stores the report and refreshes the number (RF-4, RF-11, RF-19)', async () => {
    const { service, prisma, reports, numbers } = harness();

    await expect(service.submit(USER, NUMBER, 'PHISHING_SCAM', '  robó  ')).resolves.toEqual({
      ok: true,
      replaced: false,
    });

    expect(reports).toHaveLength(1);
    expect(reports[0].comment).toBe('robó');
    // One report is below the floor, so the category does not move (RF-9).
    expect(numbers.get(NUMBER)?.category).toBe('UNIDENTIFIED');
    expect(numbers.get(NUMBER)?.total_reports).toBe(1);
    expect(prisma.phoneNumber.update).toHaveBeenCalled();
  });

  it('replaces the account report instead of adding a second one (RF-5, RF-6)', async () => {
    const { service, reports } = harness();

    await service.submit(USER, NUMBER, 'TELEMARKETING');
    const second = await service.submit(USER, NUMBER, 'PHISHING_SCAM');

    expect(second).toEqual({ ok: true, replaced: true });
    expect(reports).toHaveLength(1);
    expect(reports[0].reported_category).toBe('PHISHING_SCAM');
  });

  it('moves the category only once three distinct accounts agree (RF-7, RF-9)', async () => {
    const { service, reports, numbers } = harness();
    seedReport(reports, 1, 'TELEMARKETING');
    seedReport(reports, 2, 'TELEMARKETING');

    await service.submit(USER, NUMBER, 'TELEMARKETING');
    expect(numbers.get(NUMBER)?.category).toBe('TELEMARKETING');
    expect(numbers.get(NUMBER)?.total_reports).toBe(3);

    const belowFloor = harness();
    seedReport(belowFloor.reports, 1, 'PHISHING_SCAM');
    await belowFloor.service.submit(USER, NUMBER, 'PHISHING_SCAM');
    expect(belowFloor.numbers.get(NUMBER)?.category).toBe('UNIDENTIFIED');
  });

  it('breaks a tie toward the more dangerous category (RF-8)', async () => {
    const { service, reports, numbers } = harness();
    seedReport(reports, 1, 'DELIVERY');
    seedReport(reports, 2, 'PHISHING_SCAM');

    await service.submit(USER, NUMBER, 'TELEMARKETING');

    expect(numbers.get(NUMBER)?.category).toBe('PHISHING_SCAM');
  });

  it('ignores reports older than the window (RF-5, RF-7)', async () => {
    const { service, reports, numbers } = harness();
    const old = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000);
    seedReport(reports, 1, 'PHISHING_SCAM', old);
    seedReport(reports, 2, 'PHISHING_SCAM', old);

    await service.submit(USER, NUMBER, 'PHISHING_SCAM');

    // Only the fresh report counts, so the floor is not met and the category stays.
    expect(numbers.get(NUMBER)?.total_reports).toBe(1);
    expect(numbers.get(NUMBER)?.category).toBe('UNIDENTIFIED');
  });
});
