/**
 * Spec 016: caller identity, line type and preventive risk level.
 *
 * The labels and band boundaries are shared so the API and the device render
 * the same values; the mobile client must not recompute bands from different
 * thresholds (RF-6, RF-12, RF-15).
 */

/**
 * The placeholder an origin number takes when the carrier concealed it (Spec 004
 * RF-4). It is a wire value, not an E.164 number, so both platforms need the same
 * literal to tell a real caller from a hidden one — Spec 023 RF-13 refuses to
 * report it, and the call detail hides a rating that has nothing to attach to.
 */
export const CONCEALED_CALLER_ID = 'ANONYMOUS';

export type CallerLineType = 'MOBILE' | 'FIXED' | 'VOIP' | 'UNKNOWN';

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface CallerIdentity {
  /** Operator/carrier name, or null when unknown. */
  carrier: string | null;
  lineType: CallerLineType;
  /** 0-100 preventive risk score. */
  riskScore: number;
  riskLevel: RiskLevel;
}

/** Risk band boundaries (RF-6). */
export const RISK_BAND_LOW_MAX = 39;
export const RISK_BAND_MEDIUM_MAX = 69;

/** Spanish labels for display (RF-15). */
export const CARRIER_LABELS: Readonly<Record<CallerLineType, string>> = Object.freeze({
  MOBILE: 'Móvil',
  FIXED: 'Fija',
  VOIP: 'VoIP',
  UNKNOWN: 'Desconocido',
});

export const RISK_LEVEL_LABELS: Readonly<Record<RiskLevel, string>> = Object.freeze({
  LOW: 'Bajo',
  MEDIUM: 'Medio',
  HIGH: 'Alto',
});

/** Returns the band for a clamped 0-100 score (RF-6). */
export function riskLevelFor(score: number): RiskLevel {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  if (clamped <= RISK_BAND_LOW_MAX) {
    return 'LOW';
  }
  if (clamped <= RISK_BAND_MEDIUM_MAX) {
    return 'MEDIUM';
  }
  return 'HIGH';
}

/** Clamp a computed score to the 0-100 range. */
export function clampRiskScore(score: number): number {
  if (!Number.isFinite(score)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(score)));
}
