/**
 * Spec 023: the post-call rating contract.
 *
 * Four categories, deliberately closed: a free-text vocabulary would let one user
 * label a number in a way no one else can interpret. The three spam-like ones map
 * onto the existing number categories; `DELIVERY` is positive, because a courier
 * calling about a parcel is exactly the call a reputation system must not poison.
 */

export type ReportCategory = 'DEBT_COLLECTION' | 'TELEMARKETING' | 'PHISHING_SCAM' | 'DELIVERY';

export const REPORT_CATEGORIES: readonly ReportCategory[] = Object.freeze([
  'DEBT_COLLECTION',
  'TELEMARKETING',
  'PHISHING_SCAM',
  'DELIVERY',
]);

/** Spanish labels, shown on the rating form (RF-16). */
export const REPORT_LABELS: Readonly<Record<ReportCategory, string>> = Object.freeze({
  DEBT_COLLECTION: 'Cobranza',
  TELEMARKETING: 'Ventas',
  PHISHING_SCAM: 'Fraude',
  DELIVERY: 'Delivery',
});

/** RF-3: the comment is optional and bounded. */
export const REPORT_COMMENT_MAX = 200;

/** RF-5: the window in which one account may hold one report per number. */
export const REPORT_WINDOW_DAYS = 90;

/** RF-7, RF-9: how many distinct accounts it takes to move a number's category. */
export const REPORT_FLOOR = 3;

/**
 * Most frequent category of a set of reports (RF-7), with ties resolved toward the
 * more dangerous one (RF-8) — the order below is from most to least dangerous.
 */
export function majorityCategory(reports: readonly ReportCategory[]): ReportCategory | null {
  if (reports.length === 0) {
    return null;
  }

  const counts = new Map<ReportCategory, number>();
  for (const category of reports) {
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }

  const ranked = [...counts.entries()].sort((a, b) => {
    if (b[1] !== a[1]) {
      return b[1] - a[1];
    }
    return dangerRank(a[0]) - dangerRank(b[0]);
  });

  return ranked[0][0];
}

/** Lower is more dangerous; DELIVERY is the least dangerous. */
export function dangerRank(category: ReportCategory): number {
  switch (category) {
    case 'PHISHING_SCAM':
      return 0;
    case 'DEBT_COLLECTION':
      return 1;
    case 'TELEMARKETING':
      return 2;
    case 'DELIVERY':
      return 3;
  }
}

/** True when the value is one of the four report categories. */
export function isReportCategory(value: unknown): value is ReportCategory {
  return (
    value === 'DEBT_COLLECTION' ||
    value === 'TELEMARKETING' ||
    value === 'PHISHING_SCAM' ||
    value === 'DELIVERY'
  );
}

/** RF-3: trims and truncates the comment; never rejects for length alone. */
export function sanitizeReportComment(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, REPORT_COMMENT_MAX);
}

/** The label for a report category, falling back to the raw value. */
export function reportLabel(category: string): string {
  return isReportCategory(category) ? REPORT_LABELS[category] : category;
}
