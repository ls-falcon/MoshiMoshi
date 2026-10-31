import {
  REPORT_CATEGORIES,
  REPORT_COMMENT_MAX,
  REPORT_FLOOR,
  REPORT_LABELS,
  REPORT_WINDOW_DAYS,
  dangerRank,
  isReportCategory,
  majorityCategory,
  reportLabel,
  sanitizeReportComment,
} from './report';

describe('report contract (Spec 023)', () => {
  it('exposes exactly four labels in Spanish (RF-2, RF-16)', () => {
    expect([...REPORT_CATEGORIES]).toEqual([
      'DEBT_COLLECTION',
      'TELEMARKETING',
      'PHISHING_SCAM',
      'DELIVERY',
    ]);
    expect(REPORT_LABELS.DEBT_COLLECTION).toBe('Cobranza');
    expect(REPORT_LABELS.TELEMARKETING).toBe('Ventas');
    expect(REPORT_LABELS.PHISHING_SCAM).toBe('Fraude');
    expect(REPORT_LABELS.DELIVERY).toBe('Delivery');
    expect(reportLabel('DELIVERY')).toBe('Delivery');
    expect(reportLabel('SOMETHING')).toBe('SOMETHING');
  });

  it('fixes the anti-abuse constants (RF-5, RF-7, RF-9)', () => {
    expect(REPORT_FLOOR).toBe(3);
    expect(REPORT_WINDOW_DAYS).toBe(90);
    expect(REPORT_COMMENT_MAX).toBe(200);
  });

  it('validates the closed category set (RF-15)', () => {
    expect(isReportCategory('PHISHING_SCAM')).toBe(true);
    expect(isReportCategory('SPAM')).toBe(false);
    expect(isReportCategory(undefined)).toBe(false);
  });

  it('picks the majority and breaks ties toward the more dangerous label (RF-7, RF-8)', () => {
    expect(
      majorityCategory(['TELEMARKETING', 'TELEMARKETING', 'DELIVERY']),
    ).toBe('TELEMARKETING');
    // One each: the tie goes to the most dangerous present.
    expect(majorityCategory(['DELIVERY', 'PHISHING_SCAM', 'TELEMARKETING'])).toBe('PHISHING_SCAM');
    expect(majorityCategory([])).toBeNull();
    expect(dangerRank('PHISHING_SCAM')).toBeLessThan(dangerRank('DELIVERY'));
  });

  it('trims and truncates the comment instead of rejecting it (RF-3)', () => {
    expect(sanitizeReportComment('  hola \n  mundo  ')).toBe('hola mundo');
    expect(sanitizeReportComment('a'.repeat(REPORT_COMMENT_MAX + 50))).toHaveLength(
      REPORT_COMMENT_MAX,
    );
  });
});
