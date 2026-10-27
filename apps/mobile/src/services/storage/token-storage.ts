import * as SecureStore from 'expo-secure-store';

/**
 * Secure persistence of the session (RF-22, AGENTS.md §2.5).
 *
 * This module is the single place the mobile app reads or writes session
 * credentials. It delegates to `expo-secure-store`, which maps to hardware-backed
 * encrypted storage (`EncryptedSharedPreferences`) on Android. Tokens and user
 * identity are never written to `AsyncStorage` or to the plain SQLite database.
 */

export const ACCESS_TOKEN_KEY = 'moshimoshi.session.accessToken';
export const REFRESH_TOKEN_KEY = 'moshimoshi.session.refreshToken';
export const USER_ID_KEY = 'moshimoshi.session.userId';

export interface StoredTokens {
  userId: number;
  accessToken: string;
  refreshToken: string;
}

/** Refuses to persist a partial session, so a half-written session is impossible. */
function assertPresent(value: string, label: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Cannot persist an empty ${label}.`);
  }
}

/** Writes session credentials; throws before touching storage if any value is invalid. */
export async function saveTokens(tokens: StoredTokens): Promise<void> {
  if (!Number.isInteger(tokens.userId) || tokens.userId <= 0) {
    throw new Error('Cannot persist an empty user id.');
  }
  assertPresent(tokens.accessToken, 'access token');
  assertPresent(tokens.refreshToken, 'refresh token');

  await SecureStore.setItemAsync(USER_ID_KEY, String(tokens.userId));
  await SecureStore.setItemAsync(ACCESS_TOKEN_KEY, tokens.accessToken);
  await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, tokens.refreshToken);
}

/** Returns the stored access token, or `null` when none is present. */
export async function getAccessToken(): Promise<string | null> {
  return SecureStore.getItemAsync(ACCESS_TOKEN_KEY);
}

/** Returns the stored refresh token, or `null` when none is present. */
export async function getRefreshToken(): Promise<string | null> {
  return SecureStore.getItemAsync(REFRESH_TOKEN_KEY);
}

/** Returns the stored user id, or `null` when none is present. */
export async function getUserId(): Promise<number | null> {
  const raw = await SecureStore.getItemAsync(USER_ID_KEY);
  if (raw === null) {
    return null;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

/** Removes all session credentials, for sign-out or a forced re-authentication. */
export async function clearTokens(): Promise<void> {
  await SecureStore.deleteItemAsync(USER_ID_KEY);
  await SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY);
  await SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY);
}
