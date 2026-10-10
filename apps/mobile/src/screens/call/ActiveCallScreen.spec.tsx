import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { ActiveCallScreen } from './ActiveCallScreen';
import type {
  TakeoverResult,
  WebRtcCallManager,
} from '../../services/telephony/webrtc-call-manager';

const CALL_ID = 'v3:ui-1';
const CALLER = '+51987654343';
const TOKEN = 'ephemeral.token.value';

function managerStub(overrides: Partial<WebRtcCallManager> = {}) {
  return {
    acceptTakeover: jest.fn().mockResolvedValue({ connected: true }),
    toggleMute: jest.fn().mockResolvedValue(undefined),
    toggleSpeaker: jest.fn().mockResolvedValue(undefined),
    hangUp: jest.fn().mockResolvedValue(undefined),
    notifyCallerEnded: jest.fn().mockResolvedValue(undefined),
    // Anchored to the frozen clock so the timer starts at 00:00 rather than at the epoch.
    call: { callControlId: CALL_ID, callerNumber: CALLER, startedAtMs: Date.now() },
    isMuted: false,
    isSpeakerOn: false,
    isReceivingAudio: true,
    muteLabel: 'Silenciar',
    speakerLabel: 'Altavoz',
    hangupLabel: 'Colgar',
    banner: null,
    lastEndReason: null,
    retainedBytes: 0,
    ...overrides,
  } as unknown as WebRtcCallManager;
}

describe('ActiveCallScreen (Spec 008 RF-6, RF-7, RF-9, RF-11, RF-13, RF-20)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-10-02T12:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('connecting (RF-3, RF-6)', () => {
    it('accepts takeover on mount with the stored token', async () => {
      const manager = managerStub();
      render(<ActiveCallScreen manager={manager} accessToken={TOKEN} />);

      await waitFor(() => expect(manager.acceptTakeover).toHaveBeenCalled());
      expect(manager.acceptTakeover).toHaveBeenCalledWith(CALL_ID, TOKEN, CALLER);
    });

    it('shows the Spanish in-call label once connected (RF-20)', async () => {
      render(<ActiveCallScreen manager={managerStub()} accessToken={TOKEN} />);

      await waitFor(() => expect(screen.getByText('Llamada en curso')).toBeTruthy());
    });

    it('renders the normalized E.164 caller number (RF-6)', async () => {
      render(<ActiveCallScreen manager={managerStub()} accessToken={TOKEN} />);

      await waitFor(() => expect(screen.getByText(CALLER)).toBeTruthy());
    });
  });

  describe('connected state honesty (Spec 009 RF-22)', () => {
    it('does not present the call as active before the connection is established', async () => {
      let connectResolve: ((result: TakeoverResult) => void) | undefined;
      const manager = managerStub({
        acceptTakeover: jest.fn(
          () =>
            new Promise<TakeoverResult>((resolve) => {
              connectResolve = resolve;
            }),
        ),
      });

      render(<ActiveCallScreen manager={manager} accessToken={TOKEN} />);

      // The connection has not resolved yet, so neither the in-call label nor a
      // single control is on screen.
      expect(screen.getByTestId('active-call-connecting')).toBeTruthy();
      expect(screen.queryByText('Llamada en curso')).toBeNull();
      expect(screen.queryByTestId('active-call-hangup')).toBeNull();

      await act(async () => {
        connectResolve?.({ connected: true });
      });

      await waitFor(() => expect(screen.getByTestId('active-call-hangup')).toBeTruthy());
    });
  });

  describe('duration timer (RF-6)', () => {
    it('starts at 00:00 and counts up every second', async () => {
      render(<ActiveCallScreen manager={managerStub()} accessToken={TOKEN} />);

      await waitFor(() => expect(screen.getByTestId('active-call-duration')).toBeTruthy());
      expect(screen.getByTestId('active-call-duration').props.children).toBe('00:00');

      act(() => {
        jest.advanceTimersByTime(65_000);
      });

      await waitFor(() =>
        expect(screen.getByTestId('active-call-duration').props.children).toBe('01:05'),
      );
    });

    it('keeps counting past a minute (RF-6)', async () => {
      render(<ActiveCallScreen manager={managerStub()} accessToken={TOKEN} />);

      await waitFor(() => expect(screen.getByTestId('active-call-duration')).toBeTruthy());

      act(() => {
        jest.advanceTimersByTime(3_725_000);
      });

      await waitFor(() =>
        expect(screen.getByTestId('active-call-duration').props.children).toBe('62:05'),
      );
    });
  });

  describe('controls (RF-6, RF-7, RF-9, RF-11, RF-13, RF-20)', () => {
    it('offers the three controls once connected (RF-7, RF-9, RF-11)', async () => {
      render(<ActiveCallScreen manager={managerStub()} accessToken={TOKEN} />);

      await waitFor(() => expect(screen.getByTestId('active-call-mute')).toBeTruthy());
      expect(screen.getByTestId('active-call-speaker')).toBeTruthy();
      expect(screen.getByTestId('active-call-hangup')).toBeTruthy();
    });

    it('labels every control in Spanish (RF-20)', async () => {
      render(<ActiveCallScreen manager={managerStub()} accessToken={TOKEN} />);

      await waitFor(() => expect(screen.getByText('Silenciar')).toBeTruthy());
      expect(screen.getByText('Altavoz')).toBeTruthy();
      expect(screen.getByText('Colgar')).toBeTruthy();
    });

    it('delegates each control to the manager', async () => {
      const manager = managerStub();
      render(<ActiveCallScreen manager={manager} accessToken={TOKEN} />);

      await waitFor(() => expect(screen.getByTestId('active-call-mute')).toBeTruthy());

      fireEvent.press(screen.getByTestId('active-call-mute'));
      fireEvent.press(screen.getByTestId('active-call-speaker'));
      fireEvent.press(screen.getByTestId('active-call-hangup'));

      await waitFor(() => expect(manager.toggleMute).toHaveBeenCalled());
      expect(manager.toggleSpeaker).toHaveBeenCalled();
      expect(manager.hangUp).toHaveBeenCalled();
    });

    it('reflects the muted state in the control label (RF-16)', async () => {
      render(
        <ActiveCallScreen
          manager={managerStub({ isMuted: true, muteLabel: 'Desactivar silencio' } as never)}
          accessToken={TOKEN}
        />,
      );

      await waitFor(() => expect(screen.getByText('Desactivar silencio')).toBeTruthy());
    });
  });

  describe('termination notices (RF-13, RF-14, RF-20)', () => {
    it('shows the caller-ended banner in Spanish (RF-13, RF-20)', async () => {
      render(
        <ActiveCallScreen
          manager={managerStub({ banner: 'El interlocutor ha finalizado la llamada' } as never)}
          accessToken={TOKEN}
        />,
      );

      await waitFor(() =>
        expect(screen.getByText('El interlocutor ha finalizado la llamada')).toBeTruthy(),
      );
    });

    it('shows the network-drop banner in Spanish (RF-14, RF-20)', async () => {
      render(
        <ActiveCallScreen
          manager={managerStub({ banner: 'Llamada finalizada por pérdida de red' } as never)}
          accessToken={TOKEN}
        />,
      );

      await waitFor(() =>
        expect(screen.getByText('Llamada finalizada por pérdida de red')).toBeTruthy(),
      );
    });

    it('invites the user back when the call ends (RF-13)', async () => {
      const onClose = jest.fn();
      render(
        <ActiveCallScreen
          manager={managerStub({ banner: 'El interlocutor ha finalizado la llamada' } as never)}
          accessToken={TOKEN}
          onClose={onClose}
        />,
      );

      await waitFor(() => expect(screen.getByTestId('active-call-close-button')).toBeTruthy());
      fireEvent.press(screen.getByTestId('active-call-close-button'));

      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe('connect failure (Spec 009 RF-21)', () => {
    it('shows a Spanish failure notice and no controls', async () => {
      const manager = managerStub({
        acceptTakeover: jest.fn().mockResolvedValue({
          connected: false,
          message: 'No pudimos conectar la llamada.',
        }),
        call: null,
      });

      render(<ActiveCallScreen manager={manager} accessToken={TOKEN} />);

      await waitFor(() =>
        expect(screen.getByText('No pudimos conectar la llamada.')).toBeTruthy(),
      );
      expect(screen.queryByTestId('active-call-hangup')).toBeNull();
    });
  });
});
