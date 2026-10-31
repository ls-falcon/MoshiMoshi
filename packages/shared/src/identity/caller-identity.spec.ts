import {
  CARRIER_LABELS,
  CONCEALED_CALLER_ID,
  RISK_BAND_LOW_MAX,
  RISK_BAND_MEDIUM_MAX,
  RISK_LEVEL_LABELS,
  clampRiskScore,
  riskLevelFor,
} from './caller-identity';

describe('caller identity and risk (Spec 016)', () => {
  it('pins the concealed-caller placeholder both apps compare against (Spec 004 RF-4)', () => {
    expect(CONCEALED_CALLER_ID).toBe('ANONYMOUS');
  });
  it('maps band boundaries correctly (RF-6)', () => {
    expect(riskLevelFor(0)).toBe('LOW');
    expect(riskLevelFor(39)).toBe('LOW');
    expect(riskLevelFor(40)).toBe('MEDIUM');
    expect(riskLevelFor(69)).toBe('MEDIUM');
    expect(riskLevelFor(70)).toBe('HIGH');
    expect(riskLevelFor(100)).toBe('HIGH');
  });

  it('clamps and rounds scores', () => {
    expect(clampRiskScore(-5)).toBe(0);
    expect(clampRiskScore(150)).toBe(100);
    expect(clampRiskScore(39.6)).toBe(40);
    expect(clampRiskScore(Number.NaN)).toBe(0);
  });

  it('uses Spanish labels (RF-15)', () => {
    expect(CARRIER_LABELS.MOBILE).toBe('Móvil');
    expect(CARRIER_LABELS.FIXED).toBe('Fija');
    expect(CARRIER_LABELS.VOIP).toBe('VoIP');
    expect(CARRIER_LABELS.UNKNOWN).toBe('Desconocido');
    expect(RISK_LEVEL_LABELS.LOW).toBe('Bajo');
    expect(RISK_LEVEL_LABELS.MEDIUM).toBe('Medio');
    expect(RISK_LEVEL_LABELS.HIGH).toBe('Alto');
  });

  it('exposes band constants', () => {
    expect(RISK_BAND_LOW_MAX).toBe(39);
    expect(RISK_BAND_MEDIUM_MAX).toBe(69);
  });
});
