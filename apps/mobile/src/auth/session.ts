import {
  ACCESS_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  clearTokens,
  getAccessToken,
  getRefreshToken,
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
  accessToken: string;
  refreshToken: string;
}

/** Persists both tokens. Refuses to write a partial session. */
export async function saveSession(session: StoredSession): Promise<void> {
  await saveTokens(session);
}

/** Returns the stored session, or `null` when either half is missing. */
export async function loadSession(): Promise<StoredSession | null> {
  const accessToken = await getAccessToken();
  const refreshToken = await getRefreshToken();

  if (!accessToken || !refreshToken) {
    return null;
  }

  return { accessToken, refreshToken };
}

/** Removes both tokens, for sign-out or a forced re-registration. */
export async function clearSession(): Promise<void> {
  await clearTokens();
}
