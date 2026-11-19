/**
 * Spec 018: assistant screening, name verification and live transcription.
 *
 * Both the API and the device read these labels and shapes so the screen and
 * the webhook payload cannot drift.
 */

import type { DeepfakeVerdict } from '../call/deepfake';

export type NameMatchResult = 'MATCH' | 'MISMATCH' | 'UNKNOWN';

export interface ScreeningTranscriptFragment {
  /** The transcribed text for this fragment. */
  text: string;
  /** Monotonic index, so the device can append in order. */
  sequence: number;
}

export const ASSISTANT_NAME_GREETING = 'Hola, por favor indica tu nombre. Luego, indícame el nombre y apellido de la persona a la que quieres contactar, por favor.';

export const ASSISTANT_REASON_GREETING =
  'Gracias. Ahora dime, por favor, ¿cuál es el motivo de tu llamada? Tómate tu tiempo, te escucho.';

export const NAME_MATCH_LABELS: Readonly<Record<NameMatchResult, string>> = Object.freeze({
  MATCH: 'Nombre verificado',
  MISMATCH: 'Nombre no verificado',
  UNKNOWN: 'Nombre no verificado',
});

/** Frames pushed to the screening surface while the assistant is active. */
export const SCREENING_TRANSCRIPT_TYPE = 'screening_transcript';

export interface ScreeningUpdatePayload {
  type: typeof SCREENING_TRANSCRIPT_TYPE;
  callControlId: string;
  nameMatch: NameMatchResult;
  fragments: ScreeningTranscriptFragment[];
  /** Spec 006: present once the carrier has classified the caller's voice. */
  deepfake?: DeepfakeVerdict;
  /**
   * Spec 009: the decision window, refreshed when the reason prompt or the first
   * reason fragment arrives. The device re-arms its local dismissal timer.
   */
  deadlineAtMs?: number;
}

export function isScreeningUpdatePayload(value: unknown): value is ScreeningUpdatePayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.type === SCREENING_TRANSCRIPT_TYPE &&
    typeof record.callControlId === 'string' &&
    (record.nameMatch === 'MATCH' ||
      record.nameMatch === 'MISMATCH' ||
      record.nameMatch === 'UNKNOWN') &&
    Array.isArray(record.fragments) &&
    (record.deadlineAtMs === undefined || typeof record.deadlineAtMs === 'number')
  );
}
