import type { ApiResponse, PersonalListKind } from '@moshimoshi/shared';

import { apiClient } from './client';

/** One hashed delta; no phone number ever enters this contract (Spec 015 RF-24). */
export interface PersonalListChange {
  listType: PersonalListKind;
  action: 'ADD' | 'REMOVE';
  numberHash: string;
}

export interface PersonalListSyncResult {
  applied: number;
  entries: Record<PersonalListKind, number>;
}

/**
 * Spec 015 RF-24: the per-user key the device hashes with.
 *
 * Returned only to the authenticated owner. The caller keeps it in memory for
 * the sync batch and never persists it.
 */
export async function fetchPersonalListKey(accessToken: string): Promise<string> {
  const response = await apiClient.get<ApiResponse<{ key: string }>>(
    '/personal-lists/key',
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );

  return response.data.data.key;
}

/**
 * Spec 015 RF-12, RF-13: applies a delta.
 *
 * Idempotent server-side, so the caller may retry the same batch after a lost
 * response without duplicating an entry.
 */
export async function syncPersonalListChanges(
  accessToken: string,
  changes: readonly PersonalListChange[],
): Promise<PersonalListSyncResult> {
  const response = await apiClient.post<ApiResponse<PersonalListSyncResult>>(
    '/personal-lists/sync',
    { changes },
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );

  return response.data.data;
}
