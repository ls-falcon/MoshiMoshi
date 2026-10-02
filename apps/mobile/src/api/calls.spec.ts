import type { ApiResponse, CallHistoryItem } from '@moshimoshi/shared';

import { apiClient } from './client';
import { fetchCallHistory } from './calls';

jest.mock('./client', () => ({ apiClient: { get: jest.fn() } }));

const mockGet = apiClient.get as unknown as jest.Mock;

const ITEM: CallHistoryItem = {
  callId: 7,
  originNumber: '+51999999999',
  startedAt: '2026-10-02T12:00:00.000Z',
  endedAt: '2026-10-02T12:01:05.000Z',
  durationSeconds: 65,
  status: 'COMPLETED',
  statusLabel: 'Llamada completada',
};

describe('call history API client', () => {
  beforeEach(() => {
    mockGet.mockReset();
  });

  it('requests the history with the bearer token and unwraps the envelope (RF-12, RF-15)', async () => {
    const envelope: ApiResponse<CallHistoryItem[]> = {
      statusCode: 200,
      data: [ITEM],
      message: 'Historial de llamadas obtenido correctamente.',
    };
    mockGet.mockResolvedValue({ data: envelope });

    const result = await fetchCallHistory('access-token');

    expect(result).toEqual([ITEM]);
    expect(mockGet).toHaveBeenCalledWith('/calls', {
      headers: { Authorization: 'Bearer access-token' },
    });
  });

  it('returns an empty list when the user has no calls', async () => {
    mockGet.mockResolvedValue({ data: { statusCode: 200, data: [], message: 'ok' } });

    expect(await fetchCallHistory('access-token')).toEqual([]);
  });

  it('rejects rather than swallowing a transport failure', async () => {
    mockGet.mockRejectedValue(new Error('network down'));

    await expect(fetchCallHistory('access-token')).rejects.toThrow('network down');
  });
});