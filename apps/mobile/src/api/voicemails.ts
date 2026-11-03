import * as FileSystem from 'expo-file-system/legacy';

import type { ApiResponse, VoicemailSummary } from '@moshimoshi/shared';

import { apiClient } from './client';

export const VOICEMAILS_PATH = '/voicemails';

const LOCAL_DIR = `${FileSystem.documentDirectory ?? ''}voicemails/`;

function auth(accessToken: string): { headers: { Authorization: string } } {
  return { headers: { Authorization: `Bearer ${accessToken}` } };
}

export async function fetchVoicemails(accessToken: string): Promise<VoicemailSummary[]> {
  const response = await apiClient.get<ApiResponse<VoicemailSummary[]>>(
    VOICEMAILS_PATH,
    auth(accessToken),
  );
  return response.data.data;
}

export async function fetchVoicemailAudioUrl(
  accessToken: string,
  voicemailId: number,
): Promise<string> {
  const response = await apiClient.get<ApiResponse<{ url: string }>>(
    `${VOICEMAILS_PATH}/${voicemailId}/audio`,
    auth(accessToken),
  );
  return response.data.data.url;
}

export async function confirmVoicemailDownload(
  accessToken: string,
  voicemailId: number,
): Promise<void> {
  await apiClient.post(
    `${VOICEMAILS_PATH}/${voicemailId}/downloaded`,
    undefined,
    auth(accessToken),
  );
}

export async function deleteVoicemail(
  accessToken: string,
  voicemailId: number,
): Promise<void> {
  await apiClient.delete(`${VOICEMAILS_PATH}/${voicemailId}`, auth(accessToken));
}

/** Spec 022 RF-7: opening the message clears the inbox badge. */
export async function markVoicemailRead(
  accessToken: string,
  voicemailId: number,
): Promise<void> {
  await apiClient.post(
    `${VOICEMAILS_PATH}/${voicemailId}/read`,
    undefined,
    auth(accessToken),
  );
}

export function localVoicemailPath(voicemailId: number): string {
  return `${LOCAL_DIR}voicemail-${voicemailId}.mp3`;
}

export async function localVoicemailExists(voicemailId: number): Promise<boolean> {
  const info = await FileSystem.getInfoAsync(localVoicemailPath(voicemailId));
  return info.exists;
}

/**
 * Spec 019 RF-10: download to the app's filesystem, then confirm so the backend
 * deletes the cloud copy. A failed download leaves the cloud copy in place.
 */
export async function downloadVoicemailAudio(
  accessToken: string,
  voicemailId: number,
): Promise<string> {
  const url = await fetchVoicemailAudioUrl(accessToken, voicemailId);
  await FileSystem.makeDirectoryAsync(LOCAL_DIR, { intermediates: true });

  const destination = localVoicemailPath(voicemailId);
  // The URL returned by the authenticated endpoint is already the provider's
  // public/presigned copy. Sending the API bearer token with it can break a
  // presigned request ("only one auth mechanism allowed"), so it is downloaded
  // without headers.
  const result = await FileSystem.downloadAsync(url, destination);
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`Download failed with status ${result.status}`);
  }

  await confirmVoicemailDownload(accessToken, voicemailId);
  return result.uri;
}

export async function deleteLocalVoicemail(voicemailId: number): Promise<void> {
  const path = localVoicemailPath(voicemailId);
  const info = await FileSystem.getInfoAsync(path);
  if (info.exists) {
    await FileSystem.deleteAsync(path, { idempotent: true });
  }
}
