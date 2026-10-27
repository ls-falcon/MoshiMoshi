import {
  ACCESS_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  clearTokens,
  getAccessToken,
  getRefreshToken,
  getUserId,
  saveTokens,
} from '../services/storage/token-storage';

/**
 * Session facade over the canonical token store (RF-22, AGENTS.md 2.5).
 *
 * `token-storage` is the single implementation of secure token persistence; this
 * module keeps the Spec 001 session-shaped API used by the verification screen
 * without duplicating the storage rules.
 */

export { ACCESS_TOKEN_KEY, REFRESH_TOKEN_KEY };

export interface StoredSession {
  userId: number;
  accessToken: string;
  refreshToken: string;
}

/** Persists the session credentials. Refuses to write a partial session. */
export async function saveSession(session: StoredSession): Promise<void> {
  await saveTokens(session);
}

/** Returns the stored session, or `null` when any piece is missing. */
export async function loadSession(): Promise<StoredSession | null> {
  const userId = await getUserId();
  const accessToken = await getAccessToken();
  const refreshToken = await getRefreshToken();

  if (userId === null || !accessToken || !refreshToken) {
    return null;
  }

  return { userId, accessToken, refreshToken };
}

/** Removes all session credentials, for sign-out or a forced re-registration. */
export async function clearSession(): Promise<void> {
  await clearTokens();
}
