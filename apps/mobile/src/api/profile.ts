import type { ApiResponse, AvailabilityProfile } from '@moshimoshi/shared';

import { apiClient } from './client';

export const PROFILE_PATH = '/filtering/profile';

function auth(accessToken: string): { headers: { Authorization: string } } {
  return { headers: { Authorization: `Bearer ${accessToken}` } };
}

/** Spec 022 RF-10: the profile the cloud is applying. */
export async function fetchProfile(accessToken: string): Promise<AvailabilityProfile> {
  const response = await apiClient.get<ApiResponse<AvailabilityProfile>>(
    PROFILE_PATH,
    auth(accessToken),
  );
  return response.data.data;
}

/** Spec 022 RF-1, RF-12: persists the selection so cloud routing follows it. */
export async function saveProfile(
  accessToken: string,
  profile: AvailabilityProfile,
): Promise<AvailabilityProfile> {
  const response = await apiClient.put<ApiResponse<AvailabilityProfile>>(
    PROFILE_PATH,
    { profile },
    auth(accessToken),
  );
  return response.data.data;
}
