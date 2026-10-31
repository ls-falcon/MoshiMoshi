import type { ApiResponse, ReportCategory } from '@moshimoshi/shared';

import { apiClient } from './client';

/** Spec 023 RF-1, RF-4: the post-call rating endpoint. */
export const REPORTS_PATH = '/reports';

export interface ReportRequest {
  phoneNumber: string;
  category: ReportCategory;
  /** RF-3: optional and already trimmed by the screen. */
  comment?: string;
}

/** Whether the submission replaced this account's previous report (RF-6, RF-17). */
export interface ReportAcknowledgement {
  replaced: boolean;
}

/**
 * Rates a number after a call (Spec 023).
 *
 * No user id travels in the body: the backend stores the report against the
 * verified token's subject, so this client cannot submit on someone else's
 * behalf (RF-4, RF-12). Refusals arrive as Spanish messages from the API and are
 * surfaced unchanged by the screen.
 */
export async function submitReport(
  accessToken: string,
  request: ReportRequest,
): Promise<ReportAcknowledgement> {
  const response = await apiClient.post<ApiResponse<ReportAcknowledgement>>(
    REPORTS_PATH,
    {
      phoneNumber: request.phoneNumber,
      category: request.category,
      ...(request.comment ? { comment: request.comment } : {}),
    },
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );

  return response.data.data;
}
