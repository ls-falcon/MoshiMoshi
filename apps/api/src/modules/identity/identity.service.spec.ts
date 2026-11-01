import type { PrismaService } from '../../prisma/prisma.service';
import {
  CallerIdentityService,
  RiskScoringService,
  computeRiskScore,
} from './identity.service';
import type { NumberLookupPort } from './identity.service';

/**
 * Spec 016 RF-4, RF-5 and Spec 023 RF-10: the score is a pure function of the
 * category, the reports received in the window, the line type and whether the
 * number is verified. It had no test before, which is how the delivery weight
 * stayed at zero while the spec said it should lower risk.
 */
describe('computeRiskScore', () => {
  it('weights each category and adds report points up to the cap (Spec 016 RF-4)', () => {
    expect(computeRiskScore('PHISHING_SCAM', 0, 'MOBILE', false)).toBe(70);
    expect(computeRiskScore('TELEMARKETING', 2, 'MOBILE', false)).toBe(50);
    // 50 + (5 × 60) would be 350; the report contribution is capped at 60.
    expect(computeRiskScore('PHISHING_SCAM', 60, 'MOBILE', false)).toBe(100);
  });

  it('applies the unverified VoIP floor (Spec 016 RF-5)', () => {
    expect(computeRiskScore('UNIDENTIFIED', 0, 'VOIP', false)).toBe(40);
    // A verified entity is exempt.
    expect(computeRiskScore('OFFICIAL_ENTITY', 0, 'VOIP', true)).toBe(0);
  });

  it('treats Delivery as lowering risk and never as a report point (Spec 023 RF-10)', () => {
    // -20 clamped to the 0 floor of the 0–100 scale.
    expect(computeRiskScore('DELIVERY', 0, 'MOBILE', false)).toBe(0);
    // Ten delivery reports must not raise the score.
    expect(computeRiskScore('DELIVERY', 10, 'MOBILE', false)).toBe(0);
    // A delivery line is positive, so the unverified VoIP floor does not apply.
    expect(computeRiskScore('DELIVERY', 0, 'VOIP', false)).toBe(0);
  });

  it('leaves an uncategorised number neutral (Spec 016 RF-10)', () => {
    expect(computeRiskScore('UNIDENTIFIED', 0, 'FIXED', false)).toBe(0);
  });
});

describe('CallerIdentityService (Spec 016 RF-1, RF-7, RF-13)', () => {
  function harness(info: Awaited<ReturnType<NumberLookupPort['lookup']>>) {
    const lookup: NumberLookupPort = { lookup: jest.fn().mockResolvedValue(info) };
    const risk = { score: jest.fn().mockResolvedValue(55) } as unknown as RiskScoringService;
    const prisma = {
      call: { update: jest.fn().mockResolvedValue(undefined) },
    } as unknown as PrismaService;
    const service = new CallerIdentityService(risk, prisma, lookup);
    return { service, lookup, risk, prisma };
  }

  it('uses the lookup carrier and line type, and the reputation risk (RF-1, RF-2)', async () => {
    const { service, risk } = harness({ carrier: 'Claro', lineType: 'MOBILE' });

    await expect(service.resolve('+51999999999')).resolves.toEqual({
      carrier: 'Claro',
      lineType: 'MOBILE',
      riskScore: 55,
      riskLevel: 'MEDIUM',
    });
    expect(risk.score).toHaveBeenCalledWith('+51999999999', 'MOBILE');
  });

  it('degrades to unknown carrier/line type when the lookup fails (RF-9)', async () => {
    const { service, lookup, risk } = harness(null);
    (lookup.lookup as jest.Mock).mockRejectedValue(new Error('vendor down'));

    await expect(service.resolve('+51999999999')).resolves.toEqual({
      carrier: null,
      lineType: 'UNKNOWN',
      riskScore: 55,
      riskLevel: 'MEDIUM',
    });
    expect(risk.score).toHaveBeenCalledWith('+51999999999', 'UNKNOWN');
  });

  it('persists the identity on the call so later views can show it (RF-13)', async () => {
    const { service, prisma } = harness({ carrier: 'Claro', lineType: 'VOIP' });

    await service.persist(9, {
      carrier: 'Claro',
      lineType: 'VOIP',
      riskScore: 55,
      riskLevel: 'MEDIUM',
    });

    expect(prisma.call.update).toHaveBeenCalledWith({
      where: { call_id: 9 },
      data: {
        carrier_name: 'Claro',
        line_type: 'VOIP',
        risk_score: 55,
        risk_level: 'MEDIUM',
      },
    });
  });
});
