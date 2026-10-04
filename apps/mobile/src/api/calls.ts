import type { ApiResponse, CallHistoryItem } from '@moshimoshi/shared';

import { apiClient } from './client';

/** Spec 004 RF-12: the call-history endpoint owned by the authenticated caller. */
export const CALL_HISTORY_PATH = '/calls';

/**
 * Fetches the signed-in user's call history (RF-12, RF-15).
 *
 * The scope is decided server-side from the access token, so this client sends
 * no user id of its own: there is no parameter here that could widen the result
 * set to another account. Unwraps the shared envelope so the screen receives
 * only the wire contract.
 */
export async function fetchCallHistory(accessToken: string): Promise<CallHistoryItem[]> {
  const response = await apiClient.get<ApiResponse<CallHistoryItem[]>>(CALL_HISTORY_PATH, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  return response.data.data;
}
/** A prefix rule as the backend presents it (Spec 007 RF-15). */
export interface BlockedPrefix {
  prefixId: number;
  countryCode: string;
  prefix: string;
  /** Composed `+{callingCode}{prefix}`; stored locally so both sides compare identically. */
  blockedNumber: string;
  isDefault: boolean;
  createdAt?: string;
}

/** Spec 007 RF-13, RF-14: the user's prefix blocklist. */
export async function fetchBlockedPrefixes(accessToken: string): Promise<BlockedPrefix[]> {
  const response = await apiClient.get<ApiResponse<BlockedPrefix[]>>('/prefixes', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  return response.data.data;
}

/** Spec 007 RF-1: registers a prefix. Rejections surface the API's Spanish message. */
export async function createBlockedPrefix(
  accessToken: string,
  countryCode: string,
  prefix: string,
): Promise<BlockedPrefix> {
  const response = await apiClient.post<ApiResponse<{ prefix: BlockedPrefix }>>(
    '/prefixes',
    { countryCode, prefix },
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );

  return response.data.data.prefix;
}

/** Spec 007 RF-14, RF-17: removes a prefix immediately. */
export async function deleteBlockedPrefix(
  accessToken: string,
  prefixId: number,
): Promise<void> {
  await apiClient.delete(`/prefixes/${prefixId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}