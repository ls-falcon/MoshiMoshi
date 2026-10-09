/**
 * Countdown formatting, shared by the sign-in lockout message.
 *
 * Reduced on 2026-10-05: the code-validity helpers (`CODE_VALIDITY_SECONDS`,
 * `secondsRemaining`) belonged to the SMS verification window and were removed
 * with it. What remains is the formatting used by the 429 lockout notice, which is
 * an independent security feature and still applies.
 */

/** Formats a duration in seconds as `mm:ss`, never negative. */
export function formatCountdown(totalSeconds: number): string {
  const safe =
    Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
