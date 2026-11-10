import type {
  ActiveScreeningSnapshot,
  ApiResponse,
  CallDetail,
  CallHistoryCategory,
  CallHistoryItem,
} from '@moshimoshi/shared';

import { apiClient } from './client';

/** Spec 004 RF-12: the call-history endpoint owned by the authenticated caller. */
export const CALL_HISTORY_PATH = '/calls';

/** Spec 004 RF-19 to RF-22: the filter and the text query a list request may carry. */
export interface CallHistoryQuery {
  category?: CallHistoryCategory;
  q?: string;
}

/**
 * Fetches the signed-in user's call history (RF-12, RF-15).
 *
 * The scope is decided server-side from the access token, so this client sends
 * no user id of its own: there is no parameter here that could widen the result
 * set to another account. Unwraps the shared envelope so the screen receives
 * only the wire contract.
 *
 * The filter and query are sent only when they narrow something: the default
 * `all` chip and an empty search produce the same request as before Spec 004's
 * amendment, so the common case stays a single unparameterized read.
 */
export async function fetchCallHistory(
  accessToken: string,
  query: CallHistoryQuery = {},
): Promise<CallHistoryItem[]> {
  const params: Record<string, string> = {};
  if (query.category !== undefined && query.category !== 'all') {
    params.category = query.category;
  }
  const text = query.q?.trim() ?? '';
  if (text.length > 0) {
    params.q = text;
  }

  const response = await apiClient.get<ApiResponse<CallHistoryItem[]>>(CALL_HISTORY_PATH, {
    headers: { Authorization: `Bearer ${accessToken}` },
    ...(Object.keys(params).length > 0 ? { params } : {}),
  });

  return response.data.data;
}

/**
 * Spec 004 RF-23: one call with its screening and voicemail transcripts.
 *
 * The backend scopes the read by the token and answers `404` for another
 * account's call, so an unknown id and a forbidden id are indistinguishable here
 * by design.
 */
export async function fetchCallDetail(
  accessToken: string,
  callId: number,
): Promise<CallDetail> {
  const response = await apiClient.get<ApiResponse<CallDetail>>(
    `${CALL_HISTORY_PATH}/${callId}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );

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

/** The acknowledgement the answer/decline/voicemail endpoints return. */
export interface CallActionAcknowledgement {
  outcome: 'answered' | 'declined' | 'voicemail';
}

/**
 * Answers an offered call (Spec 009 RF-5).
 *
 * Spec 014 (backend-dialled device leg): the body carries nothing but the
 * user's consent — no leg id, no credential. The backend recovers the
 * registration it issued from its own token audit trail, dials the device and
 * bridges after the carrier confirms. The endpoint is scoped to the
 * authenticated caller and returns `404` when the call is unknown or belongs
 * to someone else, so this client sends no user id of its own. Unwraps the
 * shared envelope so callers see only the wire contract.
 */
export async function answerCall(
  accessToken: string,
  callControlId: string,
): Promise<CallActionAcknowledgement> {
  const response = await apiClient.post<ApiResponse<CallActionAcknowledgement>>(
    `/calls/${encodeURIComponent(callControlId)}/answer`,
    undefined,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );

  return response.data.data;
}

/**
 * Spec 009 RF-21 / Spec 014 RF-10: the device answered but its media path failed.
 *
 * Distinct from declining: the offer is already answered, so the backend would
 * reject a decline with 409. This route speaks the apology and releases the
 * caller. The acknowledgement is not consumed by the call screen.
 */
export async function connectFailedCall(
  accessToken: string,
  callControlId: string,
): Promise<void> {
  await apiClient.post(
    `/calls/${encodeURIComponent(callControlId)}/connect-failed`,
    undefined,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
}

/**
 * Spec 009 RF-8: the screening this device may have missed.
 *
 * The realtime frames are live broadcasts, so a socket that was down when the
 * offer was provisioned — or an app launched from the notification — knows nothing
 * about the name result, the reason or the real deadline. Null means nothing is
 * waiting.
 */
export async function fetchActiveScreening(
  accessToken: string,
): Promise<ActiveScreeningSnapshot | null> {
  const response = await apiClient.get<ApiResponse<ActiveScreeningSnapshot | null>>(
    '/calls/screening/active',
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );

  return response.data.data;
}

/** Declines an offered call so the caller is rejected (Spec 009 RF-6). */
export async function declineCall(
  accessToken: string,
  callControlId: string,
): Promise<CallActionAcknowledgement> {
  const response = await apiClient.post<ApiResponse<CallActionAcknowledgement>>(
    `/calls/${encodeURIComponent(callControlId)}/decline`,
    undefined,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );

  return response.data.data;
}

/**
 * Sends the screened caller to the mailbox (Spec 019 RF-3).
 *
 * Distinct from declining: the caller stays connected and leaves a message, so
 * this is neither an answer nor a rejection and the backend reports `voicemail`.
 */
export async function sendToVoicemail(
  accessToken: string,
  callControlId: string,
): Promise<CallActionAcknowledgement> {
  const response = await apiClient.post<ApiResponse<CallActionAcknowledgement>>(
    `/calls/${encodeURIComponent(callControlId)}/voicemail`,
    undefined,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );

  return response.data.data;
}