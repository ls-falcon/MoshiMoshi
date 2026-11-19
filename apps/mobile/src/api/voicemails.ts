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

async function removeIfExists(uri: string): Promise<void> {
  const info = await FileSystem.getInfoAsync(uri);
  if (info.exists) {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  }
}

/**
 * Spec 019 RF-10, RF-27: download to the app's filesystem, then confirm so the
 * backend deletes the cloud copy. A failed download leaves the cloud copy in
 * place.
 *
 * The transfer writes to a `.part` file and only moves it into place once the
 * carrier returned a successful status. An interrupted download therefore never
 * leaves a partial file that `localVoicemailExists` would treat as playable.
 *
 * Spec 019 RF-28: the provider link expires after about an hour. If the transfer
 * is rejected with 403/404, the URL is requested again (the backend refreshes it
 * from the recording identity) and the download is retried once.
 */
export async function downloadVoicemailAudio(
  accessToken: string,
  voicemailId: number,
): Promise<string> {
  const destination = localVoicemailPath(voicemailId);
  const temporary = `${destination}.part`;

  await FileSystem.makeDirectoryAsync(LOCAL_DIR, { intermediates: true });
  await removeIfExists(temporary);

  try {
    let url = await fetchVoicemailAudioUrl(accessToken, voicemailId);
    let result = await FileSystem.downloadAsync(url, temporary);

    if (result.status === 403 || result.status === 404) {
      url = await fetchVoicemailAudioUrl(accessToken, voicemailId);
      result = await FileSystem.downloadAsync(url, temporary);
    }

    if (result.status < 200 || result.status >= 300) {
      throw new Error(`Download failed with status ${result.status}`);
    }

    // A stale file at the final path would make `moveAsync` fail.
    await removeIfExists(destination);
    await FileSystem.moveAsync({ from: temporary, to: destination });
    await confirmVoicemailDownload(accessToken, voicemailId);
    return destination;
  } catch (error) {
    await removeIfExists(temporary);
    throw error;
  }
}

/**
 * Spec 019 RF-13, RF-27: the local file the player needs, downloading it when it
 * is not on disk yet.
 *
 * When the file exists but the backend still marks the message pending, the
 * confirmation is retried so a download that lost its confirmation request does
 * not leave the cloud copy alive forever.
 */
export async function ensureLocalVoicemail(
  accessToken: string,
  voicemailId: number,
  status?: VoicemailSummary['status'],
): Promise<string> {
  if (await localVoicemailExists(voicemailId)) {
    if (status === 'PENDING_DOWNLOAD') {
      await confirmVoicemailDownload(accessToken, voicemailId).catch(() => undefined);
    }
    return localVoicemailPath(voicemailId);
  }

  return downloadVoicemailAudio(accessToken, voicemailId);
}

export async function deleteLocalVoicemail(voicemailId: number): Promise<void> {
  const path = localVoicemailPath(voicemailId);
  const info = await FileSystem.getInfoAsync(path);
  if (info.exists) {
    await FileSystem.deleteAsync(path, { idempotent: true });
  }
}
