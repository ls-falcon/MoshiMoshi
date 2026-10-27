import type { ApiResponse, UserProfile, UserProfileUpdate } from '@moshimoshi/shared';

import { apiClient } from './client';

/**
 * Reads the signed-in account's public profile, which is where the assigned
 * Telnyx virtual number lives (AGENTS.md 2.1).
 *
 * The backend keys the lookup to the access token's subject, so there is no user
 * id parameter here: a client cannot ask for another account's profile.
 */
export const USER_PROFILE_PATH = '/users/me';

export async function fetchUserProfile(accessToken: string): Promise<UserProfile> {
  const response = await apiClient.get<ApiResponse<UserProfile>>(USER_PROFILE_PATH, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return response.data.data;
}

/**
 * Saves the editable names and returns the stored profile (Spec 011 RF-5).
 *
 * The endpoint keys the write to the access token's subject, so there is no user
 * id parameter and a client can only ever change its own names. The response is
 * the re-read profile, which the caller uses to refresh the cache.
 */
export async function updateUserProfile(
  accessToken: string,
  update: UserProfileUpdate,
): Promise<UserProfile> {
  const response = await apiClient.patch<ApiResponse<UserProfile>>(USER_PROFILE_PATH, update, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return response.data.data;
}
