import * as SecureStore from 'expo-secure-store';

/**
 * Secure persistence of the session token pair (RF-22, AGENTS.md §2.5).
 *
 * This module is the single place the mobile app reads or writes session
 * tokens. It delegates to `expo-secure-store`, which maps to hardware-backed
 * encrypted storage (`EncryptedSharedPreferences`) on Android. Tokens are never
 * written to `AsyncStorage` or to the plain SQLite database.
 */

export const ACCESS_TOKEN_KEY = 'moshimoshi.session.accessToken';
export const REFRESH_TOKEN_KEY = 'moshimoshi.session.refreshToken';

export interface StoredTokens {
  accessToken: string;
  refreshToken: string;
}

/** Refuses to persist a partial session, so a half-written pair is impossible. */
function assertPresent(value: string, label: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Cannot persist an empty ${label}.`);
  }
}

/** Writes both tokens; throws before touching storage if either is empty. */
export async function saveTokens(tokens: StoredTokens): Promise<void> {
  assertPresent(tokens.accessToken, 'access token');
  assertPresent(tokens.refreshToken, 'refresh token');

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

/** Removes both tokens, for sign-out or a forced re-authentication. */
export async function clearTokens(): Promise<void> {
  await SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY);
  await SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY);
}
