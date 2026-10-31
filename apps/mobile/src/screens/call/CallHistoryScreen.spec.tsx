import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import type { CallHistoryItem } from '@moshimoshi/shared';

import { fetchCallHistory } from '../../api/calls';
import { CallHistoryScreen } from './CallHistoryScreen';

jest.mock('../../api/calls', () => ({ fetchCallHistory: jest.fn() }));

const fetchCallHistoryMock = fetchCallHistory as jest.MockedFunction<typeof fetchCallHistory>;

const ACCESS_TOKEN = 'access-token';
const NOW = new Date('2026-10-02T15:00:00.000Z');

function item(overrides: Partial<CallHistoryItem> = {}): CallHistoryItem {
  return {
    callId: 1,
    originNumber: '+51999999999',
    startedAt: '2026-10-02T12:00:00.000Z',
    endedAt: '2026-10-02T12:01:05.000Z',
    durationSeconds: 65,
    status: 'COMPLETED',
    statusLabel: 'Llamada completada',
    ...overrides,
  };
}

function renderScreen(onBack?: () => void, onOpenCall?: (callId: number) => void) {
  return render(
    <CallHistoryScreen accessToken={ACCESS_TOKEN} onBack={onBack} onOpenCall={onOpenCall} />,
  );
}

describe('CallHistoryScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    fetchCallHistoryMock.mockResolvedValue([]);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('loads the history with the bearer token on mount (RF-12)', async () => {
    fetchCallHistoryMock.mockResolvedValue([item()]);

    renderScreen();

    await waitFor(() => expect(fetchCallHistoryMock).toHaveBeenCalledWith(ACCESS_TOKEN));
  });

  it('renders the E.164 number, a relative time, mm:ss duration, and the Spanish badge', async () => {
    fetchCallHistoryMock.mockResolvedValue([item()]);

    renderScreen();

    await waitFor(() => expect(screen.getByText('+51999999999')).toBeTruthy());
    expect(screen.getByTestId('call-row-1-time').props.children).toMatch(/^Hoy, \d{2}:\d{2}$/);
    expect(screen.getByTestId('call-row-1-duration').props.children).toBe('01:05');
    expect(screen.getByText('Llamada completada')).toBeTruthy();
  });

  it('color-codes the status badge per outcome (RF-13, RF-17)', async () => {
    fetchCallHistoryMock.mockResolvedValue([
      item({ callId: 1, status: 'BLOCKED_PREFIX', statusLabel: 'Prefijo bloqueado' }),
      item({ callId: 2, status: 'SILENCED_PROFILE', statusLabel: 'Llamada silenciada' }),
      item({ callId: 3, status: 'ROBOCALL_BLOCKED', statusLabel: 'Robocall bloqueado' }),
      item({ callId: 4, status: 'ANSWERED', statusLabel: 'Contestada' }),
    ]);

    renderScreen();

    await waitFor(() => expect(screen.getByText('Prefijo bloqueado')).toBeTruthy());

    // Distinct fills per verdict, so the badge is legible at a glance. The style
    // prop is an array (base + per-status override), so it is flattened first.
    const badgeFill = (label: string) =>
      StyleSheet.flatten(screen.getByText(label).props.style).backgroundColor;

    expect(badgeFill('Prefijo bloqueado')).toBe('#b42318');
    expect(badgeFill('Llamada silenciada')).toBe('#b54708');
    expect(badgeFill('Robocall bloqueado')).toBe('#7a5af8');
    expect(badgeFill('Contestada')).toBe('#475467');
  });

  it('shows an in-progress marker instead of a duration for a live call', async () => {
    fetchCallHistoryMock.mockResolvedValue([
      item({
        callId: 9,
        status: 'RINGING',
        statusLabel: 'Timbrando',
        endedAt: null,
        durationSeconds: 0,
      }),
    ]);

    renderScreen();

    await waitFor(() => expect(screen.getByText('Timbrando')).toBeTruthy());
    expect(screen.getByTestId('call-row-9-duration').props.children).toBe('En curso');
  });

  it('renders the empty state when the user has no calls', async () => {
    renderScreen();

    await waitFor(() => expect(screen.getByTestId('call-history-empty')).toBeTruthy());
    expect(screen.getByText(/todavía no hay llamadas/i)).toBeTruthy();
  });

  it('refetches on pull to refresh (RF-12)', async () => {
    fetchCallHistoryMock.mockResolvedValue([item()]);
    renderScreen();
    await waitFor(() => expect(fetchCallHistoryMock).toHaveBeenCalledTimes(1));

    fetchCallHistoryMock.mockResolvedValue([item(), item({ callId: 2 })]);
    // The native RefreshControl is not exposed in the RNTL tree, so the pull is
    // simulated by invoking the handler the control is given.
    await act(async () => {
      screen.getByTestId('call-history-list').props.refreshControl.props.onRefresh();
    });

    await waitFor(() => expect(fetchCallHistoryMock).toHaveBeenCalledTimes(2));
    // The refreshed payload now has two rows sharing the origin number.
    expect(screen.getAllByText('+51999999999')).toHaveLength(2);
  });

  it('surfaces a load failure in Spanish and keeps a retry affordance (RF-13, RF-17)', async () => {
    fetchCallHistoryMock.mockRejectedValue({
      response: { data: { message: 'No autorizado.' } },
    });

    renderScreen();

    await waitFor(() =>
      expect(screen.getByTestId('call-history-error').props.children).toBe('No autorizado.'),
    );
    expect(screen.getByTestId('call-history-retry-button')).toBeTruthy();
  });

  it('falls back to a Spanish message when the failure carries none', async () => {
    fetchCallHistoryMock.mockRejectedValue(new Error('Network Error'));

    renderScreen();

    await waitFor(() =>
      expect(screen.getByTestId('call-history-error').props.children).toBe(
        'No pudimos cargar el historial de llamadas.',
      ),
    );
  });

  it('calls onBack when the header button is pressed', async () => {
    const onBack = jest.fn();
    renderScreen(onBack);

    fireEvent.press(screen.getByTestId('call-history-back-button'));

    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('offers the five filters with their Spanish labels (RF-19)', async () => {
    renderScreen();

    await waitFor(() => expect(fetchCallHistoryMock).toHaveBeenCalled());

    for (const key of ['all', 'blocked', 'answered', 'transcribed', 'voicemail']) {
      expect(screen.getByTestId(`call-history-filter-${key}`)).toBeTruthy();
    }
    expect(screen.getByText('Todas')).toBeTruthy();
    expect(screen.getByText('Bloqueadas')).toBeTruthy();
    expect(screen.getByText('Atendidas')).toBeTruthy();
    expect(screen.getByText('Transcritas')).toBeTruthy();
    expect(screen.getByText('Buzón')).toBeTruthy();
  });

  it('narrows the request when a filter is selected (RF-20)', async () => {
    renderScreen();
    await waitFor(() => expect(fetchCallHistoryMock).toHaveBeenCalledTimes(1));

    fireEvent.press(screen.getByTestId('call-history-filter-blocked'));

    await waitFor(() =>
      expect(fetchCallHistoryMock).toHaveBeenLastCalledWith(ACCESS_TOKEN, {
        category: 'blocked',
        q: '',
      }),
    );
  });

  it('only searches from two characters, and says so after one (RF-21)', async () => {
    renderScreen();
    await waitFor(() => expect(fetchCallHistoryMock).toHaveBeenCalledTimes(1));

    fireEvent.changeText(screen.getByTestId('call-history-search'), '9');
    act(() => {
      jest.advanceTimersByTime(300);
    });

    expect(fetchCallHistoryMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('call-history-search-hint')).toBeTruthy();

    fireEvent.changeText(screen.getByTestId('call-history-search'), '98');
    act(() => {
      jest.advanceTimersByTime(300);
    });

    await waitFor(() =>
      expect(fetchCallHistoryMock).toHaveBeenLastCalledWith(ACCESS_TOKEN, {
        category: 'all',
        q: '98',
      }),
    );
  });

  it('names the active filter when nothing matches (RF-24)', async () => {
    renderScreen();
    await waitFor(() => expect(fetchCallHistoryMock).toHaveBeenCalled());

    fireEvent.press(screen.getByTestId('call-history-filter-blocked'));

    await waitFor(() =>
      expect(screen.getByTestId('call-history-empty-message').props.children).toBe(
        'No hay llamadas bloqueadas.',
      ),
    );
  });

  it('shows the range that rejected a call (Spec 007 RF-22)', async () => {
    fetchCallHistoryMock.mockResolvedValue([
      item({
        callId: 4,
        status: 'BLOCKED_PREFIX',
        statusLabel: 'Prefijo bloqueado',
        blockedRange: '+5114',
      }),
    ]);

    renderScreen();

    await waitFor(() =>
      expect(screen.getByTestId('call-row-4-blocked-range').props.children).toBe(
        'Bloqueado por prefijo +5114',
      ),
    );
  });

  it('opens the detail of the pressed call (RF-23)', async () => {
    fetchCallHistoryMock.mockResolvedValue([item({ callId: 12 })]);
    const onOpenCall = jest.fn();

    renderScreen(undefined, onOpenCall);

    await waitFor(() => expect(screen.getByTestId('call-row-12')).toBeTruthy());
    fireEvent.press(screen.getByTestId('call-row-12'));

    expect(onOpenCall).toHaveBeenCalledWith(12);
  });
});