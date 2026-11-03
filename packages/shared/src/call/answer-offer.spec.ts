import {
  ANSWER_ACTION_LABELS,
  ANSWER_OFFER_DEADLINE_MS,
  type AnswerOffer,
  type AnswerOfferState,
} from './answer-offer';

describe('answer-offer contract (Spec 009 RF-10, RF-24, RF-25; Spec 019 RF-2)', () => {
  it('exposes exactly one Spanish label per action (RF-10, RF-25)', () => {
    expect(Object.keys(ANSWER_ACTION_LABELS).sort()).toEqual([
      'answer',
      'decline',
      'voicemail',
    ]);
    expect(ANSWER_ACTION_LABELS.answer).toBe('Contestar');
    expect(ANSWER_ACTION_LABELS.decline).toBe('Rechazar');
    expect(ANSWER_ACTION_LABELS.voicemail).toBe('Enviar a buzón');
  });

  it('freezes the label map so the UI cannot redefine a label', () => {
    expect(Object.isFrozen(ANSWER_ACTION_LABELS)).toBe(true);
  });

  it('fixes the deadline at 20 seconds (RF-8, RF-24)', () => {
    expect(ANSWER_OFFER_DEADLINE_MS).toBe(20_000);
  });

  it('carries the offer window and state the two platforms agree on', () => {
    const offeredAt = new Date('2026-01-01T00:00:00.000Z');
    const deadlineAt = new Date(offeredAt.getTime() + ANSWER_OFFER_DEADLINE_MS);
    const state: AnswerOfferState = 'offered';
    const offer: AnswerOffer = {
      callControlId: 'v3:offer-1',
      userId: 7,
      originNumber: '+51987654343',
      offeredAt: offeredAt.toISOString(),
      deadlineAt: deadlineAt.toISOString(),
      state,
    };

    expect(offer.deadlineAt).toBe('2026-01-01T00:00:20.000Z');
    expect(offer.state).toBe('offered');
  });
});
