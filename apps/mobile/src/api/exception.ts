import type {
  ApiResponse,
  ExceptionDurationMinutes,
  ExceptionMode,
  TemporaryExceptionStatus,
} from '@moshimoshi/shared';

import { apiClient } from './client';

export const EXCEPTION_PATH = '/filtering/exception';

function auth(accessToken: string): { headers: { Authorization: string } } {
  return { headers: { Authorization: `Bearer ${accessToken}` } };
}

/** The mirrored window as the backend holds it (RF-8). */
export async function fetchException(
  accessToken: string,
): Promise<TemporaryExceptionStatus> {
  const response = await apiClient.get<ApiResponse<TemporaryExceptionStatus>>(
    EXCEPTION_PATH,
    auth(accessToken),
  );
  return response.data.data;
}

/**
 * Mirrors an activation (RF-8, RF-15).
 *
 * The backend derives its expiry from the arrival instant, so a retry sends the
 * minutes that are *left* rather than the original duration: otherwise a device
 * that was offline for ten minutes would ask the cloud to relax for a full window
 * again and cloud routing would outlive the device's own relaxation.
 */
export async function mirrorActivation(
  accessToken: string,
  mode: ExceptionMode,
  durationMinutes: ExceptionDurationMinutes,
  expiresAt: string,
): Promise<TemporaryExceptionStatus> {
  const response = await apiClient.post<ApiResponse<TemporaryExceptionStatus>>(
    EXCEPTION_PATH,
    { mode, durationMinutes, expiresAt },
    auth(accessToken),
  );
  return response.data.data;
}

/** Mirrors a cancellation so cloud routing restores too (RF-11). */
export async function mirrorCancel(accessToken: string): Promise<TemporaryExceptionStatus> {
  const response = await apiClient.delete<ApiResponse<TemporaryExceptionStatus>>(
    EXCEPTION_PATH,
    auth(accessToken),
  );
  return response.data.data;
}
