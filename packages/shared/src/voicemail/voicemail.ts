/**
 * Spec 019: smart voicemail, local audio and notification.
 */

export type VoicemailDownloadStatus = 'PENDING_DOWNLOAD' | 'AVAILABLE' | 'DELETED';

export interface VoicemailSummary {
  voicemailId: number;
  callId: number;
  callerNumber: string;
  transcript: string;
  excerpt: string;
  durationSeconds: number;
  recordedAt: string;
  status: VoicemailDownloadStatus;
  /** Spec 022 RF-7: null until the user opens the message; drives the inbox badge. */
  readAt: string | null;
}

/** True while the message has never been opened (Spec 022 RF-7). */
export function isUnread(voicemail: Pick<VoicemailSummary, 'readAt'>): boolean {
  return voicemail.readAt === null;
}

export const VOICEMAIL_PUSH_TYPE = 'voicemail_ready';

export interface VoicemailPushPayload {
  type: typeof VOICEMAIL_PUSH_TYPE;
  voicemailId: number;
  callerNumber: string;
  excerpt: string;
}

export const VOICEMAIL_LABELS = Object.freeze({
  title: 'Nuevo mensaje de voz',
  empty: 'No tienes mensajes de voz',
  play: 'Reproducir',
  pause: 'Pausar',
  delete: 'Eliminar',
  pending: 'Descarga pendiente',
  retry: 'Reintentar descarga',
  unknownCaller: 'Desconocido',
  unread: 'Sin leer',
  back: 'Volver',
});

export const VOICEMAIL_EXCERPT_MAX = 120;

/** Short, single-line excerpt used by the push and the inbox. */
export function transcriptExcerpt(
  transcript: string,
  maxLength: number = VOICEMAIL_EXCERPT_MAX,
): string {
  const normalized = transcript.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export function isVoicemailPushPayload(value: unknown): value is VoicemailPushPayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.type === VOICEMAIL_PUSH_TYPE &&
    typeof record.voicemailId === 'number' &&
    typeof record.callerNumber === 'string' &&
    typeof record.excerpt === 'string'
  );
}
