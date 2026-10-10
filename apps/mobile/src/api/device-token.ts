import type { ApiResponse } from '@moshimoshi/shared';

import { apiClient } from './client';

/**
 * Spec 009 RF-13, RF-16: the device's FCM registration endpoint.
 *
 * The backend keys the token to the account behind the access token, so neither
 * call sends a user id: there is no parameter here that could register a device
 * against another account. The token itself is opaque to this app — it only
 * relays the value Firebase mints.
 */
export const DEVICE_TOKEN_PATH = '/users/me/fcm-token';

/** Registers this device to receive takeover prompts (RF-13). */
export async function registerDeviceToken(
  accessToken: string,
  fcmToken: string,
): Promise<void> {
  await apiClient.patch(
    DEVICE_TOKEN_PATH,
    { fcmToken },
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
}

/** Forgets this device so the account is undeliverable again (RF-16). */
export async function clearDeviceToken(accessToken: string): Promise<void> {
  await apiClient.delete(DEVICE_TOKEN_PATH, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

/** Re-exported so callers can reason about the response envelope. */
export type DeviceTokenResponse = ApiResponse<null>;
