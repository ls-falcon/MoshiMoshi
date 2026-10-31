import type { ApiResponse } from '@moshimoshi/shared';

import { apiClient } from './client';
import { submitReport, type ReportAcknowledgement } from './reports';

jest.mock('./client', () => ({ apiClient: { post: jest.fn() } }));

const mockPost = apiClient.post as unknown as jest.Mock;

describe('report API client (Spec 023)', () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  it('posts the rating with the token and unwraps the acknowledgement (RF-4, RF-17)', async () => {
    const envelope: ApiResponse<ReportAcknowledgement> = {
      statusCode: 200,
      data: { replaced: true },
      message: 'Reporte actualizado.',
    };
    mockPost.mockResolvedValue({ data: envelope });

    const result = await submitReport('access-token', {
      phoneNumber: '+51999999999',
      category: 'PHISHING_SCAM',
      comment: 'robó',
    });

    expect(result).toEqual({ replaced: true });
    expect(mockPost).toHaveBeenCalledWith(
      '/reports',
      {
        phoneNumber: '+51999999999',
        category: 'PHISHING_SCAM',
        comment: 'robó',
      },
      { headers: { Authorization: 'Bearer access-token' } },
    );
  });

  it('omits an empty comment rather than sending a blank one (RF-3)', async () => {
    mockPost.mockResolvedValue({
      data: { statusCode: 200, data: { replaced: false }, message: 'Reporte registrado.' },
    });

    await submitReport('access-token', {
      phoneNumber: '+51999999999',
      category: 'DELIVERY',
    });

    expect(mockPost).toHaveBeenCalledWith(
      '/reports',
      { phoneNumber: '+51999999999', category: 'DELIVERY' },
      { headers: { Authorization: 'Bearer access-token' } },
    );
  });

  it('propagates a refusal so the screen can show the API message (RF-14, RF-16)', async () => {
    mockPost.mockRejectedValue({
      response: { data: { message: 'Ese número está en tu lista blanca.' } },
    });

    await expect(
      submitReport('access-token', { phoneNumber: '+51999999999', category: 'TELEMARKETING' }),
    ).rejects.toBeTruthy();
  });
});
