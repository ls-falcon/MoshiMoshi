import { fireEvent, render, screen } from '@testing-library/react-native';

import { TakeoverOfferScreen } from './TakeoverOfferScreen';
import type { ActiveCallTakeoverPayload } from '../../modules/telecom/call-intent';

const OFFER: ActiveCallTakeoverPayload = {
  callControlId: 'ctrl-1',
  callerNumber: '+51987654343',
  startedAtMs: 1_700_000_000_000,
};

function renderScreen(overrides: {
  onAnswer?: () => void;
  onDecline?: () => void;
  onVoicemail?: () => void;
} = {}) {
  return render(
    <TakeoverOfferScreen
      offer={OFFER}
      onAnswer={overrides.onAnswer ?? jest.fn()}
      onDecline={overrides.onDecline ?? jest.fn()}
      onVoicemail={overrides.onVoicemail ?? jest.fn()}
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
      />,
    );

    expect(screen.queryByTestId('screening-name-match')).toBeNull();
    expect(screen.queryByTestId('screening-transcript')).toBeNull();
    // The three actions are still there: the user still decides.
    expect(screen.getByText('Contestar')).toBeTruthy();
    expect(screen.getByText('Enviar a buzón')).toBeTruthy();
  });

  it('delegates the mailbox handoff without declining (Spec 019 RF-3)', () => {    const onVoicemail = jest.fn();
    const onDecline = jest.fn();
    renderScreen({ onVoicemail, onDecline });

    fireEvent.press(screen.getByTestId('takeover-offer-voicemail'));

    expect(onVoicemail).toHaveBeenCalledTimes(1);
    expect(onDecline).not.toHaveBeenCalled();
  });
});
