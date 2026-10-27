/**
 * Spec 020: the temporary "expecting a call" exception.
 *
 * The window relaxes filtering for a fixed duration. The device owns the timer
 * and the UI, the backend records the same window so cloud routing relaxes too,
 * and both read this one contract so "direct ring" cannot mean one thing on the
 * phone and another at signalling.
 *
 * Timestamps are ISO strings, like every other value that crosses the wire, and
 * the remaining time is derived from the clock rather than stored.
 */

/** How unknown calls are treated while the exception is active. */
export type ExceptionMode = 'DIRECT_RING' | 'BASIC_SCREENING';

/** The three durations a user may choose (RF-1). */
export const EXCEPTION_DURATION_MINUTES = Object.freeze([15, 30, 60] as const);

export type ExceptionDurationMinutes = (typeof EXCEPTION_DURATION_MINUTES)[number];

/** The exception as both platforms see it. */
export interface TemporaryException {
  mode: ExceptionMode;
  /** ISO instant at which the window ends; the configuration restores after it. */
  expiresAt: string;
  /** ISO instant the window started, for the status screen. */
  startedAt: string;
}

/** Why a window ended, which is what the notice states. */
export type ExceptionEndReason = 'expired' | 'cancelled';

/** The status the device and the backend agree on. */
export interface TemporaryExceptionStatus {
  /** True only while a window exists and its expiry is still in the future. */
  active: boolean;
  exception: TemporaryException | null;
  /**
   * True when the backend mirror is in force. False means local relaxation still
   * applies but cloud-routed calls are filtered normally (RF-15).
   */
  cloudActive: boolean;
}

/**
 * Spanish labels for the activation, the mode choice, the countdown, the cancel
 * action and the notice (RF-17).
 *
 * The UI reads these instead of writing its own strings, so a translated label
 * is changed in exactly one place for both platforms.
 */
export const EXCEPTION_LABELS = Object.freeze({
  title: 'Esperando llamada',
  description: 'Deja pasar llamadas desconocidas por un tiempo limitado',
  modeTitle: '¿Cómo tratamos las llamadas desconocidas?',
  directRing: 'Timbrar directo',
  directRingHint: 'El teléfono suena sin asistente.',
  basicScreening: 'Filtro básico',
  basicScreeningHint: 'El asistente pregunta el motivo, pero no bloquea.',
  durationTitle: '¿Cuánto tiempo?',
  activate: 'Activar',
  cancel: 'Cancelar excepción',
  activeTitle: 'Excepción activa',
  remainingPrefix: 'Termina en',
  expiredNotice: 'La excepción terminó. El filtrado normal está de vuelta.',
  cancelledNotice: 'Cancelaste la excepción. El filtrado normal está de vuelta.',
  cloudPendingNotice:
    'La relajación en la nube aún no está activa; las llamadas que pasan por la nube siguen filtradas.',
  minutesSuffix: 'min',
});

/** Milliseconds in one minute, so the durations and the tests share one value. */
export const MINUTE_MS = 60_000;

/** The instant `minutes` after `from`, as an ISO string. */
export function exceptionExpiry(
  minutes: ExceptionDurationMinutes,
  from: Date = new Date(),
): string {
  return new Date(from.getTime() + minutes * MINUTE_MS).toISOString();
}

/**
 * True while the window is still in the future.
 *
 * A read must never trust a stored "active" flag alone: the timestamp is the
 * authority, so a backend whose cron has not run yet still behaves correctly
 * (AGENTS.md §7).
 */
export function isExceptionActive(
  exception: TemporaryException | null,
  now: Date = new Date(),
): boolean {
  if (exception === null) {
    return false;
  }
  const expiry = Date.parse(exception.expiresAt);
  return Number.isFinite(expiry) && expiry > now.getTime();
}

/** Whole minutes left, rounded up, and never negative. */
export function remainingMinutes(
  exception: TemporaryException | null,
  now: Date = new Date(),
): number {
  if (exception === null) {
    return 0;
  }
  const expiry = Date.parse(exception.expiresAt);
  if (!Number.isFinite(expiry)) {
    return 0;
  }
  const left = expiry - now.getTime();
  return left <= 0 ? 0 : Math.ceil(left / MINUTE_MS);
}

/**
 * The remaining time as the status screen shows it, e.g. `Termina en 12 min`.
 *
 * A window with less than a minute left reports `1` rather than `0`, because a
 * visible `0` reads as "finished" while the exception is still relaxing calls.
 */
export function formatRemaining(
  exception: TemporaryException | null,
  now: Date = new Date(),
): string {
  const minutes = remainingMinutes(exception, now);
  if (minutes <= 0) {
    return '';
  }
  return `${EXCEPTION_LABELS.remainingPrefix} ${minutes} ${EXCEPTION_LABELS.minutesSuffix}`;
}

/** The notice to show when a window ends, whichever way it ended (RF-12). */
export function exceptionEndNotice(reason: ExceptionEndReason): string {
  return reason === 'cancelled'
    ? EXCEPTION_LABELS.cancelledNotice
    : EXCEPTION_LABELS.expiredNotice;
}

/** True when `value` is one of the two modes, for validating wire input. */
export function isExceptionMode(value: unknown): value is ExceptionMode {
  return value === 'DIRECT_RING' || value === 'BASIC_SCREENING';
}

/** True when `value` is one of the three allowed durations. */
export function isExceptionDuration(value: unknown): value is ExceptionDurationMinutes {
  return (
    typeof value === 'number' &&
    (EXCEPTION_DURATION_MINUTES as readonly number[]).includes(value)
  );
}
