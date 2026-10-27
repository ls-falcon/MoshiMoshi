import { create, type InternalAxiosRequestConfig } from 'axios';

import type { ApiResponse } from '@moshimoshi/shared';

import { type StoredSession, loadSession, saveSession } from '../auth/session';
import { API_BASE_URL } from '../config/env';

/**
 * Below the 300 ms normative filter budget in spirit: the local SQLite engine
 * (AGENTS.md 11.5) is what must answer an incoming call fast, so a network call
 * is never on the critical path. This timeout only bounds non-critical refreshes.
 */
const REQUEST_TIMEOUT_MS = 5000;

export const apiClient = create({
  baseURL: API_BASE_URL,
  timeout: REQUEST_TIMEOUT_MS,
  headers: { 'Content-Type': 'application/json' },
});

/**
 * Spec 012 RF-2, RF-7: a single sink for "the session is no longer valid".
 *
 * Only an explicit 401 counts. A transport failure (offline, timeout) or a 5xx
 * has no `response.status`, so it never reaches the handler and the user stays
 * signed in (RF-4). The navigator registers the handler for the life of the app
 * and uses it to end the local session; the client itself stays navigation-free.
 */
type UnauthorizedHandler = () => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

/**
 * Spec 002 RF-5, RF-7 / Spec 013: the rotated pair a successful refresh returns.
 *
 * Call sites thread `accessToken` in explicitly (e.g. `fetchCallHistory(token)`),
 * so quietly rotating the stored pair is invisible to them until the navigator
 * replaces its in-memory session. This handler is that bridge.
 */
type SessionRefreshedHandler = (session: StoredSession) => void;

let sessionRefreshedHandler: SessionRefreshedHandler | null = null;

export function setSessionRefreshedHandler(handler: SessionRefreshedHandler | null): void {
  sessionRefreshedHandler = handler;
}

/**
 * Paths whose 401 is a credential decision rather than an expired access token. A
 * failed sign-in must never trigger a refresh, and a failed refresh must not
 * recurse into itself.
 */
const AUTH_PATHS = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout'];

function isAuthPath(url: string | undefined): boolean {
  return url !== undefined && AUTH_PATHS.some((path) => url.includes(path));
}

/**
 * Single-flight token rotation. Concurrent 401s share one refresh, so the backend
 * never sees the same refresh token presented twice — rotation treats a replay as
 * a compromise and revokes the family (Spec 002 RF-6). Resolves to the new access
 * token, or `null` when the session cannot be renewed.
 */
let refreshInFlight: Promise<string | null> | null = null;

function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight === null) {
    refreshInFlight = performRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

async function performRefresh(): Promise<string | null> {
  const stored = await loadSession();
  if (stored === null) {
    return null;
  }

  try {
    const response = await apiClient.post<ApiResponse<StoredSession>>('/auth/refresh', {
      refreshToken: stored.refreshToken,
    });
    const rotated = response.data.data;
    if (!rotated?.accessToken || !rotated?.refreshToken) {
      return null;
    }

    const next: StoredSession = {
      userId: stored.userId,
      accessToken: rotated.accessToken,
      refreshToken: rotated.refreshToken,
    };
    await saveSession(next);
    sessionRefreshedHandler?.(next);
    return next.accessToken;
  } catch {
    return null;
  }
}

/** A request config carrying our retry marker back through the interceptor. */
interface RetryableRequestConfig extends InternalAxiosRequestConfig {
  __retried?: boolean;
}

/** Reads the bearer token a request was sent with, or null when it carried none. */
function bearerToken(config: RetryableRequestConfig): string | null {
  const header = config.headers.Authorization;
  return typeof header === 'string' && header.startsWith('Bearer ')
    ? header.slice('Bearer '.length)
    : null;
}

/**
 * Spec 012 / Spec 002: a 401 on an authenticated request rotates the session once
 * and replays the request with the fresh token. Only when rotation fails does it
 * fall through to the unauthorized handler — so a short-lived access token no
 * longer signs the user out mid-session, while a genuinely dead session still does.
 */
apiClient.interceptors.response.use(
  (response) => response,
  async (error: unknown) => {
    const axiosError = error as {
      response?: { status?: number };
      config?: RetryableRequestConfig;
    };
    const status = axiosError.response?.status;
    const config = axiosError.config;

    if (status !== 401) {
      return Promise.reject(error);
    }

    // Auth endpoints, or a request already replayed once: this 401 is final. A
    // failed refresh is handled by its own caller, not reported here, so the
    // unauthorized handler still fires exactly once for one dead session.
    if (!config || isAuthPath(config.url) || config.__retried) {
      if (!config || !config.url?.includes('/auth/refresh')) {
        unauthorizedHandler?.();
      }
      return Promise.reject(error);
    }

    // A staggered 401 can arrive after another request already rotated the
    // session. Replaying with the current token avoids presenting an
    // already-revoked refresh token, which rotation reads as a replay
    // (Spec 002 RF-6).
    const stored = await loadSession();
    const presented = bearerToken(config);
    if (stored !== null && presented !== null && stored.accessToken !== presented) {
      config.__retried = true;
      config.headers.Authorization = `Bearer ${stored.accessToken}`;
      return apiClient.request(config);
    }

    const accessToken = await refreshAccessToken();
    if (accessToken === null) {
      unauthorizedHandler?.();
      return Promise.reject(error);
    }

    config.__retried = true;
    config.headers.Authorization = `Bearer ${accessToken}`;
    return apiClient.request(config);
  },
);

export async function fetchHealth(): Promise<ApiResponse<{ status: string }>> {
  const response = await apiClient.get<ApiResponse<{ status: string }>>('/health');
  return response.data;
}
