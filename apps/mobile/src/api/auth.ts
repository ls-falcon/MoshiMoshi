import type { ApiResponse } from '@moshimoshi/shared';

import { apiClient } from './client';

/**
 * Authentication calls used by the mobile screens.
 *
 * Registration is one request since 2026-10-05: it provisions the virtual
 * number server-side and returns the session, so there is no code entry step.
 * data is null when the email was already registered, which the server reports
 * with the same acknowledgement a new account gets so it cannot be used to probe
 * for registered addresses. A phone that is already taken is a 400 instead.
 */

export interface RegistrationRequest {
  email: string;
  /** Spec 011: the account holder's first name, trimmed before submit. */
  firstName: string;
  /** Spec 011: the account holder's last name, trimmed before submit. */
  lastName: string;
  password: string;
  countryCode: string;
  telephoneNumber: string;
}

/** Shape the API returns for both register and resend (RF-5). */
/** Credentials the sign-in screen submits to `POST /auth/login` (RF-15). */
export interface SignInRequest {
  email: string;
  password: string;
}

/** The rotating session pair a successful sign-in returns (RF-1, RF-17). */
export interface AuthenticatedSession {
  userId: number;
  accessToken: string;
  refreshToken: string;
}

/** The account as registration returns it, already provisioned with a number. */
export interface RegisteredUser {
  userId: number;
  email: string;
  /** Spec 011: seeded into the session so the profile has names at once. */
  firstName: string;
  lastName: string;
  telnyxNumber: string;
  isVerified: true;
}

/** What a successful registration carries. */
export interface RegistrationSession {
  accessToken: string;
  refreshToken: string;
  user: RegisteredUser;
}

/**
 * Registers and signs in.
 *
 * `data` is null when the email was already registered: the server answers
 * identically to a fresh success so the endpoint cannot be used to discover which
 * addresses exist. A phone already in use surfaces as a 400 with a Spanish
 * message, which the caller shows.
 */
export async function registerAccount(
  payload: RegistrationRequest,
): Promise<ApiResponse<RegistrationSession | null>> {
  const response = await apiClient.post<ApiResponse<RegistrationSession | null>>(
    '/auth/register',
    payload,
  );
  return response.data;
}

export async function loginAccount(
  payload: SignInRequest): Promise<ApiResponse<AuthenticatedSession>> {
  const response = await apiClient.post<ApiResponse<AuthenticatedSession>>('/auth/login', payload);
  return response.data;
}

/**
 * Ends the presented session server-side (Spec 013 RF-4), revoking the refresh
 * token per Spec 002 RF-11.
 *
 * Best-effort by design: a user-initiated sign-out must never be blocked by an
 * unreachable server, so a failed revocation is swallowed and the caller
 * proceeds to clear the local session (Spec 013 RF-9). A stale token that never
 * reached the server is harmless — it is revoked on the next successful call or
 * expires on its own.
 */
export async function signOut(refreshToken: string): Promise<void> {
  try {
    await apiClient.post('/auth/logout', { refreshToken });
  } catch {
    // Best-effort: the local session ends regardless of the server's answer.
  }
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
