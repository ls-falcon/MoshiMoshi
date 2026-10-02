import type { ApiResponse } from '@moshimoshi/shared';

import { apiClient } from './client';

/**
 * Registration and verification calls used by the mobile auth screens.
 *
 * Every function returns the shared envelope (`{ statusCode, data, message }`)
 * unmodified, so the screens read the same `message` the API produces instead
 * of re-deriving Spanish copy (RF-26).
 */

export interface RegistrationRequest {
  email: string;
  password: string;
  countryCode: string;
  telephoneNumber: string;
}

/** Shape the API returns for both register and resend (RF-5). */
export interface RegistrationAcknowledgement {
  email: string;
}

export interface VerifiedUser {
  userId: number;
  email: string;
  telnyxNumber: string;
  isVerified: true;
}

export interface VerifiedSession {
  accessToken: string;
  refreshToken: string;
  user: VerifiedUser;
}

/** Credentials the sign-in screen submits to `POST /auth/login` (RF-15). */
export interface SignInRequest {
  email: string;
  password: string;
}

/** The rotating session pair a successful sign-in returns (RF-1, RF-17). */
export interface AuthenticatedSession {
  accessToken: string;
  refreshToken: string;
}

export async function registerAccount(
  payload: RegistrationRequest,
): Promise<ApiResponse<RegistrationAcknowledgement>> {
  const response = await apiClient.post<ApiResponse<RegistrationAcknowledgement>>(
    '/auth/register',
    payload,
  );
  return response.data;
}

export async function verifyPhoneCode(request: {
  email: string;
  code: string;
}): Promise<ApiResponse<VerifiedSession>> {
  const response = await apiClient.post<ApiResponse<VerifiedSession>>(
    '/auth/verify-phone',
    request,
  );
  return response.data;
}

export async function resendVerificationCode(
  email: string,
): Promise<ApiResponse<RegistrationAcknowledgement>> {
  const response = await apiClient.post<ApiResponse<RegistrationAcknowledgement>>(
    '/auth/resend-code',
    { email },
  );
  return response.data;
}

export async function loginAccount(
  payload: SignInRequest,
): Promise<ApiResponse<AuthenticatedSession>> {
  const response = await apiClient.post<ApiResponse<AuthenticatedSession>>('/auth/login', payload);
  return response.data;
}

/**
 * Extracts a user-facing Spanish message from an Axios failure.
 *
 * The global `ValidationPipe` returns `message` as a string array, while service
 * rejections use a single string; both are surfaced. Anything else (network
 * failure, unexpected shape) yields the caller's fallback so a raw stack trace
 * is never shown (RF-26).
 */
export function extractApiErrorMessage(error: unknown, fallback: string): string {
  const message = (error as { response?: { data?: { message?: unknown } } } | null)?.response?.data
    ?.message;

  if (typeof message === 'string' && message.trim().length > 0) {
    return message;
  }

  if (Array.isArray(message)) {
    const messages = message.filter(
      (entry): entry is string => typeof entry === 'string' && entry.length > 0,
    );
    if (messages.length > 0) {
      return messages.join('\n');
    }
  }

  return fallback;
}

/**
 * Reads the HTTP status from an Axios failure, or `null` when the request never
 * reached the server. The sign-in screen uses it to distinguish the 429 lockout
 * (RF-16) from the uniform 401 credential rejection (RF-8) without parsing copy.
 */
export function extractApiStatus(error: unknown): number | null {
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof status === 'number' ? status : null;
}
