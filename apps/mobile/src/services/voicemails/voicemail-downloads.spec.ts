import type { VoicemailSummary } from '@moshimoshi/shared';

import { ensureLocalVoicemail, fetchVoicemails } from '../../api/voicemails';
import {
  PENDING_RETRY_DELAY_MS,
  downloadPendingVoicemails,
  resetVoicemailDownloadsForTests,
} from './voicemail-downloads';

jest.mock('../../api/voicemails', () => ({
  fetchVoicemails: jest.fn(),
  ensureLocalVoicemail: jest.fn(),
}));

const fetchVoicemailsMock = fetchVoicemails as jest.MockedFunction<typeof fetchVoicemails>;
const ensureLocalVoicemailMock = ensureLocalVoicemail as jest.MockedFunction<
  typeof ensureLocalVoicemail
>;

const ACCESS_TOKEN = 'access-token';

function message(
  voicemailId: number,
  status: VoicemailSummary['status'] = 'PENDING_DOWNLOAD',
): VoicemailSummary {
  return {
    voicemailId,
    callId: voicemailId + 100,
    callerNumber: '+51999999999',
    transcript: 'Hola.',
    excerpt: 'Hola.',
    durationSeconds: 5,
    recordedAt: '2026-11-19T00:00:00.000Z',
    status,
    readAt: null,
  };
}

describe('downloadPendingVoicemails (Spec 019 RF-13, RF-29)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetVoicemailDownloadsForTests();
    fetchVoicemailsMock.mockResolvedValue([]);
    ensureLocalVoicemailMock.mockResolvedValue('file:///voicemails/1.mp3');
  });

  it('downloads every pending message and returns the ids', async () => {
    fetchVoicemailsMock.mockResolvedValue([
      message(1),
      message(2, 'AVAILABLE'),
      message(3),
    ]);

    await expect(downloadPendingVoicemails(ACCESS_TOKEN)).resolves.toEqual([1, 3]);

    expect(ensureLocalVoicemailMock).toHaveBeenCalledWith(ACCESS_TOKEN, 1, 'PENDING_DOWNLOAD');
    expect(ensureLocalVoicemailMock).toHaveBeenCalledWith(ACCESS_TOKEN, 3, 'PENDING_DOWNLOAD');
    expect(ensureLocalVoicemailMock).not.toHaveBeenCalledWith(
      ACCESS_TOKEN,
      2,
      expect.anything(),
    );
  });

  it('does nothing when every message is already available', async () => {
    fetchVoicemailsMock.mockResolvedValue([message(1, 'AVAILABLE')]);

    await expect(downloadPendingVoicemails(ACCESS_TOKEN)).resolves.toEqual([]);
    expect(ensureLocalVoicemailMock).not.toHaveBeenCalled();
  });

  it('retries a failed download once after the short delay', async () => {
    jest.useFakeTimers();
    fetchVoicemailsMock.mockResolvedValue([message(1)]);
    ensureLocalVoicemailMock
      .mockRejectedValueOnce(new Error('recording not ready'))
      .mockResolvedValueOnce('file:///voicemails/1.mp3');

    const sweep = downloadPendingVoicemails(ACCESS_TOKEN);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(PENDING_RETRY_DELAY_MS + 10);

    await expect(sweep).resolves.toEqual([1]);
    expect(ensureLocalVoicemailMock).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });

  it('leaves a message pending when both attempts fail', async () => {
    jest.useFakeTimers();
    fetchVoicemailsMock.mockResolvedValue([message(1)]);
    ensureLocalVoicemailMock.mockRejectedValue(new Error('offline'));

    const sweep = downloadPendingVoicemails(ACCESS_TOKEN);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(PENDING_RETRY_DELAY_MS + 10);

    await expect(sweep).resolves.toEqual([]);
    expect(ensureLocalVoicemailMock).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });

  it('shares one sweep between concurrent callers', async () => {
    fetchVoicemailsMock.mockResolvedValue([message(1)]);

    const first = downloadPendingVoicemails(ACCESS_TOKEN);
    const second = downloadPendingVoicemails(ACCESS_TOKEN);

    await expect(Promise.all([first, second])).resolves.toEqual([[1], [1]]);
    expect(fetchVoicemailsMock).toHaveBeenCalledTimes(1);
    expect(ensureLocalVoicemailMock).toHaveBeenCalledTimes(1);
  });
});
