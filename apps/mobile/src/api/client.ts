import { create } from 'axios';

import type { ApiResponse } from '@moshimoshi/shared';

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

export async function fetchHealth(): Promise<ApiResponse<{ status: string }>> {
  const response = await apiClient.get<ApiResponse<{ status: string }>>('/health');
  return response.data;
}
