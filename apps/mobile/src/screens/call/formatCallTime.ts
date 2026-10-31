/**
 * Relative timestamps for the call history (Spec 004 RF-12).
 *
 * A call log is read by scanning for "when was this", so the label leads with the
 * day relation (`Hoy`, `Ayer`) and only falls back to a date once that stops
 * being useful. Spanish, like every other user-facing string.
 */

import { formatCallDuration } from '@moshimoshi/shared';

const MINUTES_IN_DAY = 24 * 60;
const UNKNOWN_TIME_LABEL = 'Hora desconocida';

/** A call with no end instant is still ringing, so it has no duration to show. */
export const IN_PROGRESS_LABEL = 'En curso';

/**
 * The duration a call row shows: `mm:ss`, or the in-progress marker while the
 * call has not ended. Shared by the history list and the call detail so the two
 * cannot describe the same live call differently.
 */
export function callDurationLabel(call: {
  endedAt: string | null;
  durationSeconds: number;
}): string {
  return call.endedAt === null ? IN_PROGRESS_LABEL : formatCallDuration(call.durationSeconds);
}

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

/** `HH:MM` in 24-hour form, the convention the rest of the app uses. */
function clockTime(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/** Days elapsed, truncated, so "yesterday" is decided by calendar day not hours. */
function calendarDayDistance(from: Date, to: Date): number {
  const startOfFrom = new Date(from.getFullYear(), from.getMonth(), from.getDate()).getTime();
  const startOfTo = new Date(to.getFullYear(), to.getMonth(), to.getDate()).getTime();
  return Math.round((startOfTo - startOfFrom) / (60 * 1000 * MINUTES_IN_DAY));
}

/**
 * Formats an ISO timestamp relative to `now`.
 *
 * A malformed value yields a neutral label instead of `Invalid Date`: the log is
 * still worth showing, only its time is unknown. A timestamp ahead of `now`
 * (device clock skew, a server clock slightly ahead) is rendered like any other
 * time rather than being treated as malformed.
 */
export function formatRelativeCallTime(startedAt: string, now: Date = new Date()): string {
  const parsed = new Date(startedAt);
  if (Number.isNaN(parsed.getTime())) {
    return UNKNOWN_TIME_LABEL;
  }

  const dayDistance = calendarDayDistance(parsed, now);

  if (dayDistance === 0) {
    return `Hoy, ${clockTime(parsed)}`;
  }
  if (dayDistance === 1) {
    return `Ayer, ${clockTime(parsed)}`;
  }

  const day = String(parsed.getDate()).padStart(2, '0');
  const month = MONTHS_SHORT[parsed.getMonth()];
  return `${day} ${month}, ${clockTime(parsed)}`;
}

/**
 * The exact instant of a call, for the detail screen (Spec 004 RF-23).
 *
 * The list answers "when relative to now"; the detail is where the user checks
 * the date itself, so it shows the full calendar day with the year.
 */
export function formatAbsoluteCallTime(startedAt: string): string {
  const parsed = new Date(startedAt);
  if (Number.isNaN(parsed.getTime())) {
    return UNKNOWN_TIME_LABEL;
  }

  const day = String(parsed.getDate()).padStart(2, '0');
  const month = MONTHS_SHORT[parsed.getMonth()];
  return `${day} ${month} ${parsed.getFullYear()}, ${clockTime(parsed)}`;
}