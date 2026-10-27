/** Spanish date for the list rows; a malformed value never renders `Invalid Date`. */

const MONTHS_SHORT = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
] as const;

export const UNKNOWN_ADDED_DATE = 'Fecha desconocida';

/** `23 oct 2026`, the short form used by the rest of the app. */
export function formatAddedDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return UNKNOWN_ADDED_DATE;
  }

  return `${date.getDate()} ${MONTHS_SHORT[date.getMonth()]} ${date.getFullYear()}`;
}
