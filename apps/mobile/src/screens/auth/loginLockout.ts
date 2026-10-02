/**
 * Lockout countdown derivation for the sign-in screen (RF-16).
 *
 * The API reports the remaining lock as an integer number of minutes in the
 * Spanish 429 message; the screen turns that into a live seconds countdown.
 * The clock is a display hint only — the server remains the authority that
 * rejects every attempt until the lock actually expires.
 */

const LOCKOUT_MINUTES_PATTERN = /en\s+(\d+)\s+minutos?/i;

/** Shown when the API locks the account without a parseable duration. */
export const LOCKOUT_FALLBACK_SECONDS = 60;

/**
 * Extracts the lock window, in seconds, from the Spanish lockout message.
 * Returns `null` when the message carries no positive whole-minute duration,
 * so the caller can fall back instead of rendering a zero-length countdown.
 */
export function lockoutSecondsFromMessage(message: string): number | null {
  const match = LOCKOUT_MINUTES_PATTERN.exec(message);
  if (!match) {
    return null;
  }

  const minutes = Number(match[1]);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return null;
  }

  return minutes * 60;
}
