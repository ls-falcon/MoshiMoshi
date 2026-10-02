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
  ROBOCALL_BLOCKED: 'Robocall bloqueado',
  FORWARDED_VOICEMAIL: 'Enviada a buzón de voz',
  FORWARDED_SCREENING: 'Derivada a detección',
  REJECTED: 'Rechazada',
  MISSED: 'Perdida',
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
