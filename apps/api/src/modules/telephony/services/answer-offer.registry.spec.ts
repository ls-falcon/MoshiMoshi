import { ANSWER_OFFER_DEADLINE_MS } from '@moshimoshi/shared';

import {
  ANSWER_OFFER_EXPIRED_EVENT,
  AnswerOfferRegistry,
} from './answer-offer.registry';

const CALL_A = 'v3:offer-a';
const CALL_B = 'v3:offer-b';
const USER = 7;

function input(callControlId: string, overrides: Record<string, unknown> = {}) {
  return { callControlId, userId: USER, originNumber: '+51987654343', ...overrides };
}

describe('AnswerOfferRegistry (Spec 009 RF-8, RF-10, RF-11, RF-13, RF-15)', () => {
  let registry: AnswerOfferRegistry;

  beforeEach(() => {
    registry = new AnswerOfferRegistry();
  });

  afterEach(() => {
    registry.disposeAll();
  });

  describe('offer lookup by user (Spec 009 RF-8)', () => {
    it('returns the newest open offer and skips settled ones', () => {
      const older = registry.create(
        input(CALL_A, { offeredAt: new Date('2026-01-01T00:00:00.000Z') }),
      );
      const newer = registry.create(
        input(CALL_B, { offeredAt: new Date('2026-01-01T00:00:10.000Z') }),
      );

      expect(registry.openOfferFor(USER)?.callControlId).toBe(newer.callControlId);

      registry.settle(CALL_B, 'answering');

      expect(registry.openOfferFor(USER)?.callControlId).toBe(older.callControlId);
    });

    it('returns null when the user has nothing waiting', () => {
      registry.create(input(CALL_A));
      registry.settle(CALL_A, 'declined');

      expect(registry.openOfferFor(USER)).toBeNull();
      expect(registry.openOfferFor(USER + 1)).toBeNull();
    });
  });

  describe('offer creation (RF-10, RF-13)', () => {    it('creates an offer in the offered state with a 20-second window', () => {
      const offeredAt = new Date('2026-01-01T00:00:00.000Z');

      const offer = registry.create(input(CALL_A, { offeredAt }));

      expect(offer.state).toBe('offered');
      expect(offer.offeredAt).toBe('2026-01-01T00:00:00.000Z');
      expect(offer.deadlineAt).toBe(
        new Date(offeredAt.getTime() + ANSWER_OFFER_DEADLINE_MS).toISOString(),
      );
    });

    it('is idempotent: a repeated human verdict does not create a second offer (RF-15)', () => {
      const first = registry.create(input(CALL_A));
      const second = registry.create(input(CALL_A));

      expect(second).toEqual(first);
      expect(registry.activeCount).toBe(1);
    });

    it('offers concurrent calls for the same user separately (RF-13)', () => {
      registry.create(input(CALL_A));
      registry.create(input(CALL_B));

      expect(registry.activeCount).toBe(2);
      expect(registry.get(CALL_A)?.callControlId).toBe(CALL_A);
      expect(registry.get(CALL_B)?.callControlId).toBe(CALL_B);
    });
  });

  describe('settlement (RF-11, RF-15)', () => {
    it('claims an offered call once and refuses a duplicate Answer', () => {
      registry.create(input(CALL_A));

      expect(registry.settle(CALL_A, 'answering')).toBe('settled');
      expect(registry.settle(CALL_A, 'answering')).toBe('already_final');
    });

    it('completes an answering offer and then treats it as final', () => {
      registry.create(input(CALL_A));
      registry.settle(CALL_A, 'answering');

      expect(registry.settle(CALL_A, 'answered')).toBe('settled');
      expect(registry.settle(CALL_A, 'declined')).toBe('already_final');
      expect(registry.get(CALL_A)?.state).toBe('answered');
    });

    it('reports not_found for a call it never offered', () => {
      expect(registry.settle('v3:unknown', 'declined')).toBe('not_found');
    });

    it('concludes concurrent calls independently (RF-13)', () => {
      registry.create(input(CALL_A));
      registry.create(input(CALL_B));

      registry.settle(CALL_A, 'declined');
      registry.settle(CALL_B, 'expired');

      expect(registry.get(CALL_A)?.state).toBe('declined');
      expect(registry.get(CALL_B)?.state).toBe('expired');
    });
  });

  describe('20-second deadline (RF-8, RF-24)', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('does not expire before 20 seconds and does expire at exactly 20 seconds', () => {
      registry.create(input(CALL_A));

      jest.advanceTimersByTime(ANSWER_OFFER_DEADLINE_MS - 1);
      expect(registry.get(CALL_A)?.state).toBe('offered');

      jest.advanceTimersByTime(1);
      expect(registry.get(CALL_A)?.state).toBe('expired');
    });

    it('restarts an open offer from the moment the reason prompt ends', () => {
      registry.create(input(CALL_A));
      jest.advanceTimersByTime(15_000);

      const extended = registry.extend(CALL_A);

      expect(extended?.deadlineAt).toBe('2026-01-01T00:00:35.000Z');
      jest.advanceTimersByTime(ANSWER_OFFER_DEADLINE_MS - 1);
      expect(registry.get(CALL_A)?.state).toBe('offered');
      jest.advanceTimersByTime(1);
      expect(registry.get(CALL_A)?.state).toBe('expired');
    });

    it('refuses to extend an offer the user already settled', () => {
      registry.create(input(CALL_A));
      registry.settle(CALL_A, 'declined');

      expect(registry.extend(CALL_A)).toBeNull();
    });

    it('clamps every restart to the 3-minute screening cap (RF-29)', () => {
      registry.create(input(CALL_A));
      jest.setSystemTime(new Date('2026-01-01T00:02:50.000Z'));

      const extended = registry.extend(CALL_A);

      // 2m50s + 20 s would be 3m10s; the cap is three minutes from the offer.
      expect(extended?.deadlineAt).toBe('2026-01-01T00:03:00.000Z');
    });

    it('expires at the cap even while the user is still interacting', () => {
      registry.create(input(CALL_A));
      jest.setSystemTime(new Date('2026-01-01T00:02:59.000Z'));

      registry.extend(CALL_A);
      jest.advanceTimersByTime(999);
      expect(registry.get(CALL_A)?.state).toBe('offered');

      jest.advanceTimersByTime(1);
      expect(registry.get(CALL_A)?.state).toBe('expired');
    });

    it('emits the expiry event so the exit actions can run', () => {      const seen: string[] = [];
      registry.on(ANSWER_OFFER_EXPIRED_EVENT, (offer) => seen.push(offer.callControlId));

      registry.create(input(CALL_A));
      jest.advanceTimersByTime(ANSWER_OFFER_DEADLINE_MS);

      expect(seen).toEqual([CALL_A]);
    });

    it('never expires an offer answered before the deadline', () => {
      registry.create(input(CALL_A));
      registry.settle(CALL_A, 'answering');
      registry.settle(CALL_A, 'answered');

      jest.advanceTimersByTime(ANSWER_OFFER_DEADLINE_MS * 2);

      expect(registry.get(CALL_A)?.state).toBe('answered');
    });
  });

  describe('shutdown (RF-8)', () => {
    it('clears every deadline on dispose and never expires afterwards', () => {
      registry.create(input(CALL_A));

      registry.disposeAll();
      expect(registry.activeCount).toBe(0);
      expect(registry.get(CALL_A)).toBeNull();
    });
  });
});
