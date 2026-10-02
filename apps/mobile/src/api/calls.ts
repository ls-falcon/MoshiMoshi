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