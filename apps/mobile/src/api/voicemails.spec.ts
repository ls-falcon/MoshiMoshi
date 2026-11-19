import * as FileSystem from 'expo-file-system/legacy';

import { apiClient } from './client';
import {
  downloadVoicemailAudio,
  ensureLocalVoicemail,
  localVoicemailPath,
} from './voicemails';

jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///documents/',
  getInfoAsync: jest.fn(),
  makeDirectoryAsync: jest.fn(),
  downloadAsync: jest.fn(),
  moveAsync: jest.fn(),
  deleteAsync: jest.fn(),
}));

jest.mock('./client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn() },
}));

const getInfo = FileSystem.getInfoAsync as jest.Mock;
const download = FileSystem.downloadAsync as jest.Mock;
const move = FileSystem.moveAsync as jest.Mock;
const remove = FileSystem.deleteAsync as jest.Mock;
const get = apiClient.get as jest.Mock;
const post = apiClient.post as jest.Mock;

const ACCESS_TOKEN = 'access-token';
const VOICEMAIL_ID = 11;
const DESTINATION = 'file:///documents/voicemails/voicemail-11.mp3';
const TEMPORARY = `${DESTINATION}.part`;

function urlResponse(url: string) {
  return { data: { data: { url } } };
}

describe('voicemail audio download (Spec 019 RF-10, RF-27, RF-28)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getInfo.mockResolvedValue({ exists: false });
    download.mockResolvedValue({ status: 200, uri: TEMPORARY });
    move.mockResolvedValue(undefined);
    remove.mockResolvedValue(undefined);
    post.mockResolvedValue({ data: { data: null } });
    get.mockResolvedValue(urlResponse('https://media.telnyx.example/rec.mp3'));
  });

  it('downloads to a temporary file, moves it into place and confirms', async () => {
    await expect(downloadVoicemailAudio(ACCESS_TOKEN, VOICEMAIL_ID)).resolves.toBe(DESTINATION);

    expect(download).toHaveBeenCalledWith(
      'https://media.telnyx.example/rec.mp3',
      TEMPORARY,
    );
    expect(move).toHaveBeenCalledWith({ from: TEMPORARY, to: DESTINATION });
    expect(post).toHaveBeenCalledWith(
      `/voicemails/${VOICEMAIL_ID}/downloaded`,
      undefined,
      { headers: { Authorization: `Bearer ${ACCESS_TOKEN}` } },
    );
  });

  it('discards the partial file and keeps the message pending when the transfer fails', async () => {
    getInfo.mockImplementation(async (uri: string) => ({ exists: uri === TEMPORARY }));
    download.mockResolvedValue({ status: 500 });

    await expect(downloadVoicemailAudio(ACCESS_TOKEN, VOICEMAIL_ID)).rejects.toThrow(
      'Download failed with status 500',
    );

    expect(move).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith(TEMPORARY, { idempotent: true });
  });

  it('refreshes the URL and retries once when the provider link has expired', async () => {
    get
      .mockResolvedValueOnce(urlResponse('https://media.telnyx.example/expired.mp3'))
      .mockResolvedValueOnce(urlResponse('https://media.telnyx.example/fresh.mp3'));
    download
      .mockResolvedValueOnce({ status: 403 })
      .mockResolvedValueOnce({ status: 200, uri: TEMPORARY });

    await expect(downloadVoicemailAudio(ACCESS_TOKEN, VOICEMAIL_ID)).resolves.toBe(DESTINATION);

    expect(get).toHaveBeenCalledTimes(2);
    expect(download).toHaveBeenNthCalledWith(
      1,
      'https://media.telnyx.example/expired.mp3',
      TEMPORARY,
    );
    expect(download).toHaveBeenNthCalledWith(
      2,
      'https://media.telnyx.example/fresh.mp3',
      TEMPORARY,
    );
  });

  it('confirms a local file that the backend still lists as pending', async () => {
    getInfo.mockResolvedValue({ exists: true });

    await expect(
      ensureLocalVoicemail(ACCESS_TOKEN, VOICEMAIL_ID, 'PENDING_DOWNLOAD'),
    ).resolves.toBe(localVoicemailPath(VOICEMAIL_ID));

    expect(download).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith(
      `/voicemails/${VOICEMAIL_ID}/downloaded`,
      undefined,
      { headers: { Authorization: `Bearer ${ACCESS_TOKEN}` } },
    );
  });

  it('does not confirm an already available local file again', async () => {
    getInfo.mockResolvedValue({ exists: true });

    await expect(
      ensureLocalVoicemail(ACCESS_TOKEN, VOICEMAIL_ID, 'AVAILABLE'),
    ).resolves.toBe(localVoicemailPath(VOICEMAIL_ID));

    expect(post).not.toHaveBeenCalled();
  });
});
