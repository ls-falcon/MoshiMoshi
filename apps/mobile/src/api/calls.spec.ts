import type { ApiResponse, CallDetail, CallHistoryItem } from '@moshimoshi/shared';

import { apiClient } from './client';
import {
  answerCall,
  declineCall,
  sendToVoicemail,
  fetchCallDetail,
  fetchCallHistory,
  type CallActionAcknowledgement,
} from './calls';

jest.mock('./client', () => ({ apiClient: { get: jest.fn(), post: jest.fn(), delete: jest.fn() } }));

const mockGet = apiClient.get as unknown as jest.Mock;
const mockPost = apiClient.post as unknown as jest.Mock;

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
    mockPost.mockReset();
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

  it('sends the filter and query as parameters (RF-20, RF-21)', async () => {
    mockGet.mockResolvedValue({ data: { statusCode: 200, data: [], message: 'ok' } });

    await fetchCallHistory('access-token', { category: 'blocked', q: ' banco ' });

    expect(mockGet).toHaveBeenCalledWith('/calls', {
      headers: { Authorization: 'Bearer access-token' },
      params: { category: 'blocked', q: 'banco' },
    });
  });

  it('omits the default filter and an empty query from the request', async () => {
    mockGet.mockResolvedValue({ data: { statusCode: 200, data: [], message: 'ok' } });

    await fetchCallHistory('access-token', { category: 'all', q: '   ' });

    expect(mockGet).toHaveBeenCalledWith('/calls', {
      headers: { Authorization: 'Bearer access-token' },
    });
  });
});

describe('call detail API client', () => {
  beforeEach(() => {
    mockGet.mockReset();
  });

  it('reads one call with the token and unwraps the envelope (RF-23)', async () => {
    const item: CallDetail = {
      ...ITEM,
      hasTranscript: true,
      blockedRange: null,
      screeningTranscript: 'Llamo por el banco',
      voicemailTranscript: null,
    };
    mockGet.mockResolvedValue({
      data: { statusCode: 200, data: item, message: 'Detalle de la llamada.' },
    });

    const result = await fetchCallDetail('access-token', 7);

    expect(result).toEqual(item);
    expect(mockGet).toHaveBeenCalledWith('/calls/7', {
      headers: { Authorization: 'Bearer access-token' },
    });
  });
});

describe('answer/decline API client', () => {
  const ACK: ApiResponse<CallActionAcknowledgement> = {
    statusCode: 200,
    data: { outcome: 'answered' },
    message: 'Llamada contestada.',
  };

  beforeEach(() => {
    mockPost.mockReset();
  });

  it('answers as bare consent: no body, bearer header, envelope unwrapped (RF-5)', async () => {
    mockPost.mockResolvedValue({ data: ACK });

    const result = await answerCall('access-token', 'ctrl-1');

    expect(result).toEqual({ outcome: 'answered' });
    expect(mockPost).toHaveBeenCalledWith(
      '/calls/ctrl-1/answer',
      undefined,
      { headers: { Authorization: 'Bearer access-token' } },
    );
  });

  it('declines without a body and unwraps the envelope (RF-6)', async () => {
    mockPost.mockResolvedValue({
      data: { ...ACK, data: { outcome: 'declined' }, message: 'Llamada rechazada.' },
    });

    const result = await declineCall('access-token', 'ctrl-1');

    expect(result).toEqual({ outcome: 'declined' });
    expect(mockPost).toHaveBeenCalledWith('/calls/ctrl-1/decline', undefined, {
      headers: { Authorization: 'Bearer access-token' },
    });
  });

  it('escapes the call control id so it cannot break out of the path', async () => {
    mockPost.mockResolvedValue({ data: ACK });

    await declineCall('access-token', 'a/b c');

    expect(mockPost).toHaveBeenCalledWith('/calls/a%2Fb%20c/decline', undefined, {
      headers: { Authorization: 'Bearer access-token' },
    });
  });

  it('sends the call to the mailbox and reports the voicemail outcome (Spec 019 RF-3)', async () => {
    mockPost.mockResolvedValue({
      data: { ...ACK, data: { outcome: 'voicemail' }, message: 'Llamada enviada al buzón.' },
    });

    const result = await sendToVoicemail('access-token', 'ctrl-1');

    expect(result).toEqual({ outcome: 'voicemail' });
    expect(mockPost).toHaveBeenCalledWith('/calls/ctrl-1/voicemail', undefined, {
      headers: { Authorization: 'Bearer access-token' },
    });
  });

  it('rejects so the caller sees a failed bridge instead of a false success (RF-5)', async () => {
    mockPost.mockRejectedValue(new Error('Request failed with status code 502'));

    await expect(answerCall('access-token', 'ctrl-1')).rejects.toThrow('502');
  });
});