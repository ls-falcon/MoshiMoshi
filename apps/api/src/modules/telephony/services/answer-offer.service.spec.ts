import type { ScreeningHandoff } from '../../audio/services/robocall-detection.ports';
import { AnswerOfferRegistry } from './answer-offer.registry';
import {
  AnswerOfferService,
  MISSED_CALL_STATUS,
} from './answer-offer.service';

const CALL_ID = 'v3:offer-1';
const USER = 7;
const OTHER_USER = 8;
const ORIGIN = '+51987654343';

function handoff(overrides: Partial<ScreeningHandoff> = {}): ScreeningHandoff {
  return {
    callControlId: CALL_ID,
    userId: USER,
    reason: 'analysis_window_elapsed',
    audioFrames: [],
    ...overrides,
  };
}

function callRow(overrides: Record<string, unknown> = {}) {
  return {
    call_id: 1,
    origin_number: ORIGIN,
    final_status: 'RINGING',
    started_at: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function harness() {
  const registry = new AnswerOfferRegistry();
  const notification = {
    notifyTakeoverAvailable: jest.fn().mockResolvedValue({ signalled: true, pushed: true }),
  };
  const comfortAudio = { stopRingback: jest.fn().mockResolvedValue(true) };
  const voiceBridge = { bridgeCallToUser: jest.fn().mockResolvedValue({ bridged: true }) };
  const activeCall = { markAnswered: jest.fn().mockResolvedValue(undefined) };
  const callControl = { hangupCall: jest.fn().mockResolvedValue(true) };
  const prisma = {
    call: {
      findUnique: jest.fn().mockResolvedValue(callRow()),
      update: jest.fn().mockResolvedValue(callRow()),
    },
  };

  const service = new AnswerOfferService(
    registry,
    notification as never,
    comfortAudio as never,
    voiceBridge as never,
    activeCall as never,
    callControl as never,
    prisma as never,
  );

  return { service, registry, notification, comfortAudio, voiceBridge, activeCall, callControl, prisma };
}

describe('AnswerOfferService (Spec 009)', () => {
  describe('offer only on a human verdict (RF-2, RF-3, RF-4)', () => {
    it('creates one offer and dispatches it with the deadline', async () => {
      const h = harness();

      await h.service.beginScreening(handoff());

      const offer = h.registry.get(CALL_ID);
      expect(offer?.state).toBe('offered');
      expect(offer?.originNumber).toBe(ORIGIN);
      expect(h.notification.notifyTakeoverAvailable).toHaveBeenCalledWith(
        expect.objectContaining({
          callControlId: CALL_ID,
          userId: USER,
          callerNumber: ORIGIN,
          deadlineAtMs: new Date(offer!.deadlineAt).getTime(),
        }),
      );
    });

    it('does not create a second offer for a repeated verdict (RF-15)', async () => {
      const h = harness();

      await h.service.beginScreening(handoff());
      await h.service.beginScreening(handoff());

      expect(h.notification.notifyTakeoverAvailable).toHaveBeenCalledTimes(1);
      expect(h.registry.activeCount).toBe(1);
    });
  });

  describe('undeliverable offer (RF-9, RF-16)', () => {
    it('terminates and records a miss when neither channel reached the user', async () => {
      const h = harness();
      h.notification.notifyTakeoverAvailable.mockResolvedValue({ signalled: false, pushed: false });

      await h.service.beginScreening(handoff());

      expect(h.registry.get(CALL_ID)?.state).toBe('withdrawn');
      expect(h.comfortAudio.stopRingback).toHaveBeenCalledWith(CALL_ID);
      expect(h.callControl.hangupCall).toHaveBeenCalledWith(CALL_ID);
      expect(h.prisma.call.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ final_status: MISSED_CALL_STATUS }) }),
      );
    });
  });

  describe('Answer action (RF-5, RF-7, RF-11, RF-14, RF-22)', () => {
    it('stops the tone before bridging and records the answer', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());

      const result = await h.service.answer(CALL_ID, USER, 'v3:user-leg', 'valid.token.sig');

      expect(result.outcome).toBe('answered');
      expect(h.voiceBridge.bridgeCallToUser).toHaveBeenCalledWith(
        CALL_ID,
        'v3:user-leg',
        'valid.token.sig',
      );
      expect(h.comfortAudio.stopRingback.mock.invocationCallOrder[0]).toBeLessThan(
        h.voiceBridge.bridgeCallToUser.mock.invocationCallOrder[0],
      );
      expect(h.activeCall.markAnswered).toHaveBeenCalledWith(CALL_ID);
      expect(h.registry.get(CALL_ID)?.state).toBe('answered');
    });

    it('performs the answer only once for a repeated action (RF-11)', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());

      await h.service.answer(CALL_ID, USER, 'v3:user-leg', 'valid.token.sig');
      const second = await h.service.answer(CALL_ID, USER, 'v3:user-leg', 'valid.token.sig');

      expect(second.outcome).toBe('already_final');
      expect(h.voiceBridge.bridgeCallToUser).toHaveBeenCalledTimes(1);
    });

    it('withdraws the offer when the bridge fails', async () => {
      const h = harness();
      h.voiceBridge.bridgeCallToUser.mockResolvedValue({ bridged: false, reason: 'telnyx_rejected' });
      await h.service.beginScreening(handoff());

      const result = await h.service.answer(CALL_ID, USER, 'v3:user-leg', 'valid.token.sig');

      expect(result).toEqual({ outcome: 'bridge_failed', reason: 'telnyx_rejected' });
      expect(h.registry.get(CALL_ID)?.state).toBe('withdrawn');
      expect(h.activeCall.markAnswered).not.toHaveBeenCalled();
    });
  });

  describe('Decline action (RF-6, RF-7)', () => {
    it('hangs up once, stops the tone and records a miss', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());

      const result = await h.service.decline(CALL_ID, USER);

      expect(result.outcome).toBe('declined');
      expect(h.comfortAudio.stopRingback).toHaveBeenCalledWith(CALL_ID);
      expect(h.callControl.hangupCall).toHaveBeenCalledTimes(1);
      expect(h.registry.get(CALL_ID)?.state).toBe('declined');
      expect(h.prisma.call.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ final_status: MISSED_CALL_STATUS }) }),
      );
    });

    it('is a no-op for a second decline (RF-15)', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());

      await h.service.decline(CALL_ID, USER);
      const second = await h.service.decline(CALL_ID, USER);

      expect(second.outcome).toBe('already_final');
      expect(h.callControl.hangupCall).toHaveBeenCalledTimes(1);
    });
  });

  describe('caller hangup during the offer (RF-12)', () => {
    it('withdraws the offer and records the caller hangup', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());

      const withdrawn = await h.service.handleCallerHangup(CALL_ID);

      expect(withdrawn).toBe(true);
      expect(h.comfortAudio.stopRingback).toHaveBeenCalledWith(CALL_ID);
      expect(h.prisma.call.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ final_status: 'CALLER_HANGUP' }) }),
      );
    });

    it('does nothing when no offer is open', async () => {
      const h = harness();

      expect(await h.service.handleCallerHangup(CALL_ID)).toBe(false);
      expect(h.comfortAudio.stopRingback).not.toHaveBeenCalled();
    });
  });

  describe('deadline expiry (RF-8, RF-24)', () => {
    it('hangs up and records a miss when the window elapses', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());
      h.registry.settle(CALL_ID, 'expired');

      await h.service.handleDeadlineExpired(CALL_ID);

      expect(h.comfortAudio.stopRingback).toHaveBeenCalledWith(CALL_ID);
      expect(h.callControl.hangupCall).toHaveBeenCalledWith(CALL_ID);
      expect(h.prisma.call.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ final_status: MISSED_CALL_STATUS }) }),
      );
    });
  });

  describe('verdict protection (RF-14)', () => {
    it('never overwrites an acoustic verdict with a late offer outcome', async () => {
      const h = harness();
      h.prisma.call.findUnique.mockResolvedValue(callRow({ final_status: 'ROBOCALL_BLOCKED' }));
      await h.service.beginScreening(handoff());

      await h.service.decline(CALL_ID, USER);

      expect(h.prisma.call.update).not.toHaveBeenCalled();
    });
  });

  describe('ownership (RF-27)', () => {
    it('treats another user\'s call as not found and changes nothing', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());

      const result = await h.service.decline(CALL_ID, OTHER_USER);

      expect(result.outcome).toBe('not_found');
      expect(h.registry.get(CALL_ID)?.state).toBe('offered');
      expect(h.callControl.hangupCall).not.toHaveBeenCalled();
    });
  });
});
