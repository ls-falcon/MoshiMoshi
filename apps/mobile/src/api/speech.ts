import type { ApiResponse } from '@moshimoshi/shared';

import { apiClient } from './client';

/** Spec 021: a catalogue quick reply or free text, spoken by the assistant. */
export interface SpeakRequest {
  quickReplyId?: string;
  text?: string;
}

export async function speakToCaller(
  accessToken: string,
  callControlId: string,
  request: SpeakRequest,
): Promise<{ spoken: string }> {
  const response = await apiClient.post<ApiResponse<{ spoken: string }>>(
    `/calls/${encodeURIComponent(callControlId)}/speak`,
    request,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  return response.data.data;
}
