import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { TakeoverOfferScreen } from './TakeoverOfferScreen';
import type { ActiveCallTakeoverPayload } from '../../modules/telecom/call-intent';

const OFFER: ActiveCallTakeoverPayload = {
  callControlId: 'ctrl-1',
  callerNumber: '+51987654343',
  startedAtMs: 1_700_000_000_000,
};

/** An offer whose name result reached the device (the realtime path). */
const REASON_OFFER: ActiveCallTakeoverPayload = { ...OFFER, nameMatch: 'MATCH' };

function renderScreen(overrides: {
  offer?: ActiveCallTakeoverPayload;
  onAnswer?: () => void;
  onDecline?: () => void;
  onVoicemail?: () => void;
  onSpeak?: (request: { quickReplyId?: string; text?: string }) => Promise<void>;
} = {}) {
  return render(
    <TakeoverOfferScreen
      offer={overrides.offer ?? OFFER}
      onAnswer={overrides.onAnswer ?? jest.fn()}
      onDecline={overrides.onDecline ?? jest.fn()}
      onVoicemail={overrides.onVoicemail ?? jest.fn()}
      onSpeak={overrides.onSpeak}
    />,
  );
}

describe('TakeoverOfferScreen (Spec 009 RF-10, RF-25; Spec 019 RF-2)', () => {
  it('shows the normalized caller number', () => {
    renderScreen();

    expect(screen.getByTestId('takeover-offer-number')).toHaveTextContent('+51987654343');
  });

  it('offers exactly the three Spanish actions (RF-10, RF-25; RF-2)', () => {
    renderScreen();

    expect(screen.getByText('Contestar')).toBeTruthy();
    expect(screen.getByText('Rechazar')).toBeTruthy();
    expect(screen.getByText('Enviar a buzón')).toBeTruthy();
  });

  it('delegates the answer action', () => {
    const onAnswer = jest.fn();
    renderScreen({ onAnswer });

    fireEvent.press(screen.getByTestId('takeover-offer-answer'));

    expect(onAnswer).toHaveBeenCalledTimes(1);
  });

  it('delegates the decline action', () => {
    const onDecline = jest.fn();
    renderScreen({ onDecline });

    fireEvent.press(screen.getByTestId('takeover-offer-decline'));

    expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it('rings as a plain call during a DIRECT_RING window: no name match, no transcript (Spec 020 RF-3)', () => {
    render(
      <TakeoverOfferScreen
        offer={{
          ...OFFER,
          directRing: true,
          nameMatch: 'MISMATCH',
          transcript: 'Hola, llamo por una encuesta.',
        }}
        onAnswer={jest.fn()}
        onDecline={jest.fn()}
        onVoicemail={jest.fn()}
        onSpeak={jest.fn()}
      />,
    );

    expect(screen.queryByTestId('screening-name-match')).toBeNull();
    expect(screen.queryByTestId('screening-transcript')).toBeNull();
    // Spec 017 RF-17: a direct-ring call has no assistant, so no phrase controls.
    expect(screen.queryByTestId('screening-speech')).toBeNull();
    // The three actions are still there: the user still decides.
    expect(screen.getByText('Contestar')).toBeTruthy();
    expect(screen.getByText('Enviar a buzón')).toBeTruthy();
  });

  it('delegates the mailbox handoff without declining (Spec 019 RF-3)', () => {
    const onVoicemail = jest.fn();
    const onDecline = jest.fn();
    renderScreen({ onVoicemail, onDecline });

    fireEvent.press(screen.getByTestId('takeover-offer-voicemail'));

    expect(onVoicemail).toHaveBeenCalledTimes(1);
    expect(onDecline).not.toHaveBeenCalled();
  });

  describe('voice injection (Spec 021)', () => {
    it('offers the quick replies and sends the chosen id', async () => {
      const onSpeak = jest.fn().mockResolvedValue(undefined);
      renderScreen({ onSpeak, offer: REASON_OFFER });

      fireEvent.press(screen.getByTestId('screening-quick-who_is_calling'));

      await waitFor(() =>
        expect(onSpeak).toHaveBeenCalledWith({ quickReplyId: 'who_is_calling' }),
      );
      expect(screen.getByTestId('screening-speech-sent')).toHaveTextContent(
        'Enviado: ¿De parte de quién, por favor?',
      );
    });

    it('sends free text, capped at the shared limit', async () => {
      const onSpeak = jest.fn().mockResolvedValue(undefined);
      renderScreen({ onSpeak, offer: REASON_OFFER });

      fireEvent.changeText(screen.getByTestId('screening-speech-input'), '  Un momento  ');
      fireEvent.press(screen.getByTestId('screening-speech-send'));

      await waitFor(() => expect(onSpeak).toHaveBeenCalledWith({ text: 'Un momento' }));
      expect(screen.getByTestId('screening-speech-input').props.maxLength).toBe(100);
    });

    it('hides the controls when no screening session can accept a phrase', () => {
      renderScreen();

      expect(screen.queryByTestId('screening-speech')).toBeNull();
    });

    it('shows the controls on an offer adopted without a name result (notification path)', () => {
      // A takeover opened from the notification carries only the caller id, the
      // number and the start instant: the name result never reaches the device, so
      // it cannot be the gate. Every real offer exists after the name stage (the
      // backend provisions it once the name is resolved), and Spec 021 RF-22 is
      // enforced by the speech endpoint, which refuses while the name stage runs.
      renderScreen({ onSpeak: jest.fn(), offer: OFFER });

      expect(screen.getByTestId('screening-speech')).toBeTruthy();
    });

    it('waits for the caller to reply before enabling another phrase (RF-9)', async () => {
      const onSpeak = jest.fn().mockResolvedValue(undefined);
      const { rerender } = renderScreen({ onSpeak, offer: REASON_OFFER });

      fireEvent.press(screen.getByTestId('screening-quick-who_is_calling'));

      await waitFor(() =>
        expect(screen.getByTestId('screening-speech-waiting')).toBeTruthy(),
      );

      // The caller's reply arrives as a new transcript fragment.
      rerender(
        <TakeoverOfferScreen
          offer={{ ...REASON_OFFER, transcript: 'De parte de Ana' }}
          onAnswer={jest.fn()}
          onDecline={jest.fn()}
          onVoicemail={jest.fn()}
          onSpeak={onSpeak}
        />,
      );

      await waitFor(() =>
        expect(screen.queryByTestId('screening-speech-waiting')).toBeNull(),
      );
      fireEvent.press(screen.getByTestId('screening-quick-who_is_calling'));
      await waitFor(() => expect(onSpeak).toHaveBeenCalledTimes(2));
    });

    it('shows the reason the server refused the phrase (RF-22, RF-9)', async () => {
      const onSpeak = jest.fn().mockRejectedValue({
        response: {
          data: { message: 'Espera la respuesta del llamante antes de enviar otra frase.' },
        },
      });
      renderScreen({ onSpeak, offer: REASON_OFFER });

      fireEvent.press(screen.getByTestId('screening-quick-who_is_calling'));

      await waitFor(() =>
        expect(screen.getByTestId('screening-speech-error')).toHaveTextContent(
          'Espera la respuesta del llamante antes de enviar otra frase.',
        ),
      );
    });
  });
});
