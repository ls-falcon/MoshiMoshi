/**
 * Spec 004 RF-12, RF-17: the call-history contract shared by the API and the
 * mobile screen.
 *
 * Internal statuses stay in English (schema/telemetry), while the human label is
 * Spanish. Both platforms render from this single map so a new status can never
 * be translated two different ways.
 */

/** Internal English call statuses (Spec 004 RF-10 and future filter specs). */
export const CALL_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  RINGING: 'Timbrando',
  ANSWERED: 'Contestada',
  COMPLETED: 'Llamada completada',
  BLOCKED_PREFIX: 'Prefijo bloqueado',
  BLOCKED_BLACKLIST: 'Número bloqueado',
  SILENCED_PROFILE: 'Llamada silenciosa',
  // Spec 004 reserved this status as a placeholder; Spec 006 RF-4, RF-14 is the
  // stage that actually sets it and fixes the label the user sees.
  ROBOCALL_BLOCKED: 'Llamada automática / Grabación bloqueada',
  FORWARDED_VOICEMAIL: 'Enviada a buzón de voz',
  FORWARDED_SCREENING: 'Derivada a detección',
  REJECTED: 'Rechazada',
  MISSED: 'Perdida',
  // Spec 005 RF-3: the assistant's silence window ended the call before anyone spoke.
  PHANTOM_SILENCE: 'Llamada silenciosa / fantasma',
  // Spec 005 RF-6: the caller hung up before the screening finished, which is a
  // different event from a silent dial and must read differently to the user.
  CALLER_ABANDONED: 'Llamada abandonada',
  // Spec 008 RF-12: the user took the call over and spoke, then it concluded.
  USER_ANSWERED: 'Llamada atendida',
  // Spec 008 RF-13: the caller hung up while the takeover prompt was still up.
  CALLER_HANGUP: 'El interlocutor finalizó la llamada',
});

/** Spanish label for a status, falling back to a neutral label for unknowns. */
export function callStatusLabel(status: string): string {
  return CALL_STATUS_LABELS[status] ?? 'Desconocido';
}

/**
 * One row of the mobile call history. Timestamps are ISO strings because they
 * cross the wire as JSON; `status` is the internal English value and
 * `statusLabel` is the Spanish presentation.
 */
export interface CallHistoryItem {
  callId: number;
  originNumber: string;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number;
  status: string;
  statusLabel: string;
  /** Spec 004 RF-20, RF-23: a screening transcript exists for this call. */
  hasTranscript?: boolean;
  /** Spec 007 RF-22: the blocked range that rejected the call, when one did. */
  blockedRange?: string | null;
}

/** Spec 004 RF-23: what the call detail shows on top of the list row. */
export interface CallDetail extends CallHistoryItem {
  screeningTranscript: string | null;
  voicemailTranscript: string | null;
  /**
   * Spec 016 RF-13: the carrier/line-type/risk computed when the call was
   * screened. Null when identity was disabled or the lookup failed; `riskLevel`
   * is the presence flag, because `riskScore` defaults to 0.
   */
  carrier?: string | null;
  lineType?: string | null;
  riskScore?: number | null;
  riskLevel?: string | null;
}

/** Spec 004 RF-19: the five history chips, `all` being the default. */
export type CallHistoryCategory =
  | 'all'
  | 'blocked'
  | 'answered'
  | 'transcribed'
  | 'voicemail';

export const CALL_HISTORY_CATEGORIES: readonly CallHistoryCategory[] = Object.freeze([
  'all',
  'blocked',
  'answered',
  'transcribed',
  'voicemail',
]);

const BLOCKED_STATUSES = new Set(['BLOCKED_PREFIX', 'BLOCKED_BLACKLIST', 'ROBOCALL_BLOCKED']);
const ANSWERED_STATUSES = new Set(['ANSWERED', 'USER_ANSWERED']);

/** Spec 004 RF-20: which group a call belongs to. A call may match several. */
export function matchesHistoryCategory(
  item: Pick<CallHistoryItem, 'status' | 'hasTranscript'>,
  category: CallHistoryCategory,
): boolean {
  switch (category) {
    case 'all':
      return true;
    case 'blocked':
      return BLOCKED_STATUSES.has(item.status);
    case 'answered':
      return ANSWERED_STATUSES.has(item.status);
    case 'transcribed':
      return item.hasTranscript === true;
    case 'voicemail':
      return item.status === 'FORWARDED_VOICEMAIL';
  }
}

/**
 * Spec 004 RF-21: case- and accent-insensitive comparison text.
 *
 * Applied to both sides of the comparison, so "banco" finds "Banco" and "bancó"
 * without asking the database for an `unaccent` extension it does not have.
 */
export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** Spec 004 RF-21, RF-22: the query matches the number or the reason. */
export function matchesHistoryQuery(
  item: Pick<CallHistoryItem, 'originNumber'> & { screeningTranscript?: string | null },
  query: string,
): boolean {
  const needle = normalizeSearchText(query);
  if (needle.length === 0) {
    return true;
  }
  const number = normalizeSearchText(item.originNumber);
  const reason = normalizeSearchText(item.screeningTranscript ?? '');
  return number.includes(needle) || reason.includes(needle);
}

/**
 * Formats a duration as `mm:ss`. Minutes are not capped at 59 because a long
 * call should read `90:00`, not wrap.
 */
export function formatCallDuration(totalSeconds: number): string {
  const safe =
    Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
