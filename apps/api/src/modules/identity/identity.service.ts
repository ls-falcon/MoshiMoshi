import { Injectable, Logger } from '@nestjs/common';

import { riskLevelFor, clampRiskScore } from '@moshimoshi/shared';
import type { CallerIdentity } from '@moshimoshi/shared';

import { PrismaService } from '../../prisma/prisma.service';

export interface CarrierInfo {
  carrier: string | null;
  lineType: 'MOBILE' | 'FIXED' | 'VOIP' | 'UNKNOWN';
}

export interface NumberLookupPort {
  lookup(e164: string): Promise<CarrierInfo | null>;
}

/** Category weights (Spec 016 Task 3). */
const CATEGORY_WEIGHTS: Record<string, number> = {
  PHISHING_SCAM: 70,
  DEBT_COLLECTION: 55,
  SPAM: 50,
  TELEMARKETING: 40,
  UNIDENTIFIED: 0,
  OFFICIAL_ENTITY: 0,
  VERIFIED_SAFE: 0,
};

const REPORT_CAP = 60;
const REPORT_POINTS = 5;
const VOIP_FLOOR = 40;

export function computeRiskScore(
  category: string,
  reportsInLast90Days: number,
  lineType: string,
  isVerifiedEntity: boolean,
): number {
  const weight = CATEGORY_WEIGHTS[category] ?? 0;
  const reportContrib = Math.min(REPORT_CAP, REPORT_POINTS * reportsInLast90Days);
  let score = clampRiskScore(weight + reportContrib);
  if (lineType === 'VOIP' && !isVerifiedEntity && category !== 'OFFICIAL_ENTITY' && category !== 'VERIFIED_SAFE') {
    score = Math.max(score, VOIP_FLOOR);
  }
  return score;
}

@Injectable()
export class RiskScoringService {
  constructor(private readonly prisma: PrismaService) {}

  async score(e164: string, lineType: string): Promise<CallerIdentity['riskScore']> {
    const row = await this.prisma.phoneNumber.findUnique({
      where: { phone_number: e164 },
    });
    const category = row?.category ?? 'UNIDENTIFIED';
    const reportsInLast90Days = row?.total_reports ?? 0;
    const isVerifiedEntity = category === 'OFFICIAL_ENTITY' || category === 'VERIFIED_SAFE';
    return computeRiskScore(category, reportsInLast90Days, lineType, isVerifiedEntity);
  }
}

@Injectable()
export class CallerIdentityService {
  private readonly logger = new Logger(CallerIdentityService.name);

  constructor(
    private readonly risk: RiskScoringService,
    private readonly prisma: PrismaService,
  ) {}

  async resolve(e164: string): Promise<CallerIdentity | null> {
    try {
      const carrier: string | null = null;
      const lineType: CallerIdentity['lineType'] = 'UNKNOWN';
      const riskScore = await this.risk.score(e164, lineType);
      return {
        carrier,
        lineType,
        riskScore,
        riskLevel: riskLevelFor(riskScore),
      };
    } catch (err) {
      this.logger.warn(`identity resolve failed for ${e164}: ${(err as Error).message}`);
      const riskScore = await this.risk.score(e164, 'UNKNOWN');
      return { carrier: null, lineType: 'UNKNOWN', riskScore, riskLevel: riskLevelFor(riskScore) };
    }
  }

  async persist(callId: number, identity: CallerIdentity | null): Promise<void> {
    if (!identity) return;
    try {
      await this.prisma.call.update({
        where: { call_id: callId },
        data: {
          carrier_name: identity.carrier,
          line_type: identity.lineType,
          risk_score: identity.riskScore,
          risk_level: identity.riskLevel,
        },
      });
    } catch (err) {
      this.logger.warn(`persist failed for call ${callId}: ${(err as Error).message}`);
    }
  }
}
