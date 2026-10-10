import { fireEvent, render, screen } from '@testing-library/react-native';

import { TakeoverOfferScreen } from './TakeoverOfferScreen';
import type { ActiveCallTakeoverPayload } from '../../modules/telecom/call-intent';

const OFFER: ActiveCallTakeoverPayload = {
  callControlId: 'ctrl-1',
  callerNumber: '+51987654343',
  startedAtMs: 1_700_000_000_000,
};

describe('TakeoverOfferScreen (Spec 009 RF-10, RF-25)', () => {
  it('shows the normalized caller number', () => {
    render(<TakeoverOfferScreen offer={OFFER} onAnswer={jest.fn()} onDecline={jest.fn()} />);

    expect(screen.getByTestId('takeover-offer-number')).toHaveTextContent('+51987654343');
  });

  it('offers exactly the two Spanish actions (RF-10, RF-25)', () => {
    render(<TakeoverOfferScreen offer={OFFER} onAnswer={jest.fn()} onDecline={jest.fn()} />);

    expect(screen.getByText('Contestar')).toBeTruthy();
    expect(screen.getByText('Rechazar')).toBeTruthy();
  });

  it('delegates the answer action', () => {
    const onAnswer = jest.fn();
    render(
      <TakeoverOfferScreen offer={OFFER} onAnswer={onAnswer} onDecline={jest.fn()} />,
    );

    fireEvent.press(screen.getByTestId('takeover-offer-answer'));

    expect(onAnswer).toHaveBeenCalledTimes(1);
  });

  it('delegates the decline action', () => {
    const onDecline = jest.fn();
    render(<TakeoverOfferScreen offer={OFFER} onAnswer={jest.fn()} onDecline={onDecline} />);

    fireEvent.press(screen.getByTestId('takeover-offer-decline'));

    expect(onDecline).toHaveBeenCalledTimes(1);
  });
});
