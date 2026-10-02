/**
 * Countdown helpers for the verification screen (RF-21).
 *
 * The validity window itself is owned by the Telnyx Verify profile (RF-9); the
 * client only mirrors it so the user can see how long the current code lasts.
 * It is deliberately pure so the clock can be exercised without a renderer.
 */
export const CODE_VALIDITY_SECONDS = 600;

/**
 * Whole seconds left until `deadlineEpochMs`, rounded up so a freshly started
 * window reads its full length for the first second, and clamped at zero.
 */
export function secondsRemaining(deadlineEpochMs: number, nowEpochMs: number): number {
  const remainingMs = deadlineEpochMs - nowEpochMs;
  if (remainingMs <= 0) {
    return 0;
  }
  return Math.ceil(remainingMs / 1000);
}

/** Formats a remaining-seconds count as `mm:ss`, never rendering below zero. */
export function formatCountdown(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
