import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { VoicemailSummary } from '@moshimoshi/shared';

import {
  downloadVoicemailAudio,
  fetchVoicemails,
  localVoicemailExists,
  markVoicemailRead,
} from '../../api/voicemails';
import { downloadPendingVoicemails } from '../../services/voicemails/voicemail-downloads';
import { VoicemailInboxScreen } from './VoicemailInboxScreen';

jest.mock('../../api/voicemails', () => ({
  fetchVoicemails: jest.fn(),
  localVoicemailExists: jest.fn(),
  downloadVoicemailAudio: jest.fn(),
  markVoicemailRead: jest.fn(),
}));

jest.mock('../../services/voicemails/voicemail-downloads', () => ({
  downloadPendingVoicemails: jest.fn(),
}));

const fetchVoicemailsMock = fetchVoicemails as jest.MockedFunction<typeof fetchVoicemails>;
const localVoicemailExistsMock = localVoicemailExists as jest.MockedFunction<
  typeof localVoicemailExists
>;
const downloadVoicemailAudioMock = downloadVoicemailAudio as jest.MockedFunction<
  typeof downloadVoicemailAudio
>;
const markVoicemailReadMock = markVoicemailRead as jest.MockedFunction<
  typeof markVoicemailRead
>;
const downloadPendingVoicemailsMock = downloadPendingVoicemails as jest.MockedFunction<
  typeof downloadPendingVoicemails
>;

const ACCESS_TOKEN = 'access-token';

function message(overrides: Partial<VoicemailSummary> = {}): VoicemailSummary {
  return {
    voicemailId: 1,
    callId: 10,
    callerNumber: '+51999999999',
    transcript: 'Hola, llamo por el pedido.',
    excerpt: 'Hola, llamo por el pedido.',
    durationSeconds: 12,
    recordedAt: '2026-10-27T12:00:00.000Z',
    status: 'PENDING_DOWNLOAD',
    readAt: null,
    ...overrides,
  };
}

describe('VoicemailInboxScreen (Spec 019)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    fetchVoicemailsMock.mockResolvedValue([]);
    localVoicemailExistsMock.mockResolvedValue(false);
    downloadVoicemailAudioMock.mockResolvedValue('file:///documents/voicemails/voicemail-1.mp3');
    markVoicemailReadMock.mockResolvedValue(undefined);
    downloadPendingVoicemailsMock.mockResolvedValue([]);
  });

  it('loads the owner inbox with the bearer token (RF-14)', async () => {
    render(<VoicemailInboxScreen accessToken={ACCESS_TOKEN} />);

    await waitFor(() => expect(fetchVoicemailsMock).toHaveBeenCalledWith(ACCESS_TOKEN));
  });

  it('shows the caller, the excerpt, the received time and the pending state (RF-12, RF-14, RF-15)', async () => {
    fetchVoicemailsMock.mockResolvedValue([message()]);

    render(<VoicemailInboxScreen accessToken={ACCESS_TOKEN} />);

    await waitFor(() => expect(screen.getByText('+51999999999')).toBeTruthy());
    expect(screen.getByText('Hola, llamo por el pedido.')).toBeTruthy();
    expect(screen.getByText('Descarga pendiente')).toBeTruthy();
    // Spec 019 RF-14: the time the message was received is part of the row.
    expect(screen.getByTestId('voicemail-row-1-time').props.children).toMatch(/12:00/);
    // Spec 019 RF-11: the retry affordance is explicit, not implicit in the row.
    expect(screen.getByText('Reintentar descarga')).toBeTruthy();
  });

  it('shows the empty state rather than a blank list', async () => {
    render(<VoicemailInboxScreen accessToken={ACCESS_TOKEN} />);

    await waitFor(() => expect(screen.getByTestId('voicemail-inbox-empty')).toBeTruthy());
  });

  it('downloads pending messages automatically and clears the pending state (RF-13)', async () => {
    fetchVoicemailsMock.mockResolvedValue([message()]);
    downloadPendingVoicemailsMock.mockResolvedValue([1]);

    render(<VoicemailInboxScreen accessToken={ACCESS_TOKEN} />);

    await waitFor(() =>
      expect(downloadPendingVoicemailsMock).toHaveBeenCalledWith(ACCESS_TOKEN),
    );
    await waitFor(() => expect(screen.queryByText('Descarga pendiente')).toBeNull());
    expect(screen.queryByText('Reintentar descarga')).toBeNull();
  });

  it('keeps the pending state when the automatic sweep fails', async () => {
    fetchVoicemailsMock.mockResolvedValue([message()]);
    downloadPendingVoicemailsMock.mockRejectedValue(new Error('offline'));

    render(<VoicemailInboxScreen accessToken={ACCESS_TOKEN} />);

    await waitFor(() =>
      expect(downloadPendingVoicemailsMock).toHaveBeenCalledWith(ACCESS_TOKEN),
    );
    expect(screen.getByText('Descarga pendiente')).toBeTruthy();
    expect(screen.getByText('Reintentar descarga')).toBeTruthy();
  });

  it('offers a retry when the inbox cannot be loaded', async () => {
    fetchVoicemailsMock.mockRejectedValueOnce(new Error('offline'));

    render(<VoicemailInboxScreen accessToken={ACCESS_TOKEN} />);

    await waitFor(() => expect(screen.getByTestId('voicemail-inbox-error')).toBeTruthy());
    expect(screen.getByTestId('voicemail-inbox-retry-button')).toBeTruthy();

    fireEvent.press(screen.getByTestId('voicemail-inbox-retry-button'));

    await waitFor(() => expect(fetchVoicemailsMock).toHaveBeenCalledTimes(2));
  });

  it('downloads before opening the player (RF-10)', async () => {
    fetchVoicemailsMock.mockResolvedValue([message()]);
    const onOpen = jest.fn();

    render(<VoicemailInboxScreen accessToken={ACCESS_TOKEN} onOpen={onOpen} />);
    await waitFor(() => expect(screen.getByTestId('voicemail-row-1')).toBeTruthy());

    fireEvent.press(screen.getByTestId('voicemail-row-1'));

    await waitFor(() =>
      expect(downloadVoicemailAudioMock).toHaveBeenCalledWith(ACCESS_TOKEN, 1),
    );
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ voicemailId: 1 }));
  });

  it('opens a message already on disk without downloading it again', async () => {
    fetchVoicemailsMock.mockResolvedValue([message({ status: 'AVAILABLE' })]);
    localVoicemailExistsMock.mockResolvedValue(true);
    const onOpen = jest.fn();

    render(<VoicemailInboxScreen accessToken={ACCESS_TOKEN} onOpen={onOpen} />);
    await waitFor(() => expect(screen.getByTestId('voicemail-row-1')).toBeTruthy());

    fireEvent.press(screen.getByTestId('voicemail-row-1'));

    await waitFor(() => expect(onOpen).toHaveBeenCalled());
    expect(downloadVoicemailAudioMock).not.toHaveBeenCalled();
  });

  it('shows the unread dot until the message is opened (Spec 022 RF-7)', async () => {
    fetchVoicemailsMock.mockResolvedValue([message()]);
    const onOpen = jest.fn();

    render(<VoicemailInboxScreen accessToken={ACCESS_TOKEN} onOpen={onOpen} />);
    await waitFor(() => expect(screen.getByTestId('voicemail-row-1-unread')).toBeTruthy());

    fireEvent.press(screen.getByTestId('voicemail-row-1'));

    await waitFor(() => expect(markVoicemailReadMock).toHaveBeenCalledWith(ACCESS_TOKEN, 1));
    await waitFor(() => expect(screen.queryByTestId('voicemail-row-1-unread')).toBeNull());
  });

  it('keeps the message pending and retries on a second tap (RF-15, RF-27)', async () => {
    fetchVoicemailsMock.mockResolvedValue([message()]);
    downloadVoicemailAudioMock
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce('file:///documents/voicemails/voicemail-1.mp3');
    const onOpen = jest.fn();

    render(<VoicemailInboxScreen accessToken={ACCESS_TOKEN} onOpen={onOpen} />);
    await waitFor(() => expect(screen.getByTestId('voicemail-row-1')).toBeTruthy());

    fireEvent.press(screen.getByTestId('voicemail-row-1'));

    await waitFor(() => expect(screen.getByTestId('voicemail-inbox-error')).toBeTruthy());
    expect(onOpen).not.toHaveBeenCalled();

    // The pending state and the row survive the failure; the retry is the same tap.
    fireEvent.press(screen.getByTestId('voicemail-row-1'));

    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    expect(downloadVoicemailAudioMock).toHaveBeenCalledTimes(2);
  });
});
