import type { ScreeningHandoff } from './answer-offer.service';
import { AnswerOfferRegistry } from './answer-offer.registry';
import {
  AnswerOfferService,
  CONNECT_WAIT_TEXT,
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
    reason: 'assistant_completed',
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

function harness(
  identity: { resolve: jest.Mock; persist: jest.Mock } | null = null,
) {
  const registry = new AnswerOfferRegistry();
  const notification = {
    notifyTakeoverAvailable: jest.fn().mockResolvedValue({ signalled: true, pushed: true }),
    withdrawOffer: jest.fn().mockResolvedValue(undefined),
  };
  const comfortAudio = {
    stopRingback: jest.fn().mockResolvedValue(true),
  };
  const deviceSipBridge = {
    bridgeCallerToUserDevice: jest.fn().mockResolvedValue({ bridged: true }),
  };
  const activeCall = { markAnswered: jest.fn().mockResolvedValue(undefined) };
  const callControl = {
    hangupCall: jest.fn().mockResolvedValue(true),
    stopTranscription: jest.fn().mockResolvedValue(true),
    speak: jest.fn().mockResolvedValue(true),
  };
  const prisma = {
    call: {
      findUnique: jest.fn().mockResolvedValue(callRow()),
      update: jest.fn().mockResolvedValue(callRow()),
    },
  };
  const voicemail = { start: jest.fn().mockResolvedValue(undefined) };

  const service = new AnswerOfferService(
    registry,
    notification as never,
    comfortAudio as never,
    deviceSipBridge as never,
    activeCall as never,
    callControl as never,
    prisma as never,
    identity as never,
    voicemail as never,
  );

  return {
    service,
    registry,
    notification,
    comfortAudio,
    deviceSipBridge,
    activeCall,
    callControl,
    prisma,
    voicemail,
    identity,
  };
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

    it('restarts the decision window when the assistant extends it', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());

      const extended = h.service.extendOffer(CALL_ID);

      expect(extended).not.toBeNull();
      expect(h.registry.get(CALL_ID)?.deadlineAt).toBe(extended!.toISOString());
    });

    it('delivers the caller identity with the offer and persists it (Spec 016 RF-7, RF-13)', async () => {
      const identity = {
        resolve: jest.fn().mockResolvedValue({
          carrier: 'Claro',
          lineType: 'MOBILE',
          riskScore: 55,
          riskLevel: 'MEDIUM',
        }),
        persist: jest.fn().mockResolvedValue(undefined),
      };
      const h = harness(identity);

      await h.service.beginScreening(handoff());

      const expected = {
        carrier: 'Claro',
        lineType: 'MOBILE',
        riskScore: 55,
        riskLevel: 'MEDIUM',
      };
      expect(h.registry.get(CALL_ID)?.callerIdentity).toEqual(expected);
      expect(identity.persist).toHaveBeenCalledWith(1, expected);
      expect(h.notification.notifyTakeoverAvailable).toHaveBeenCalledWith(
        expect.objectContaining({ callerIdentity: expected }),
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
    it('stops the tone before dialling the device leg and records the answer', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());

      const result = await h.service.answer(CALL_ID, USER);

      expect(result.outcome).toBe('answered');
      expect(h.deviceSipBridge.bridgeCallerToUserDevice).toHaveBeenCalledWith(
        CALL_ID,
        USER,
      );
      expect(h.comfortAudio.stopRingback.mock.invocationCallOrder[0]).toBeLessThan(
        h.deviceSipBridge.bridgeCallerToUserDevice.mock.invocationCallOrder[0],
      );
      expect(h.activeCall.markAnswered).toHaveBeenCalledWith(CALL_ID);
      expect(h.registry.get(CALL_ID)?.state).toBe('answered');
      expect(h.callControl.speak).toHaveBeenCalledWith(CALL_ID, CONNECT_WAIT_TEXT, {
        stopCurrent: true,
        clientState: { k: 'wait' },
      });
      expect(h.callControl.speak.mock.invocationCallOrder[0]).toBeLessThan(
        h.deviceSipBridge.bridgeCallerToUserDevice.mock.invocationCallOrder[0],
      );
    });

    it('still answers when the wait phrase cannot be synthesized (RF-31)', async () => {
      const h = harness();
      h.callControl.speak.mockRejectedValue(new Error('tts unavailable'));
      await h.service.beginScreening(handoff());

      const result = await h.service.answer(CALL_ID, USER);

      expect(result.outcome).toBe('answered');
      expect(h.deviceSipBridge.bridgeCallerToUserDevice).toHaveBeenCalledWith(CALL_ID, USER);
    });

    it('performs the answer only once for a repeated action (RF-11)', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());

      await h.service.answer(CALL_ID, USER);
      const second = await h.service.answer(CALL_ID, USER);

      expect(second.outcome).toBe('already_final');
      expect(h.deviceSipBridge.bridgeCallerToUserDevice).toHaveBeenCalledTimes(1);
    });

    it('withdraws the offer when the bridge fails', async () => {
      const h = harness();
      h.deviceSipBridge.bridgeCallerToUserDevice.mockResolvedValue({
        bridged: false,
        reason: 'telnyx_rejected',
      });
      await h.service.beginScreening(handoff());

      const result = await h.service.answer(CALL_ID, USER);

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
      expect(h.callControl.speak).not.toHaveBeenCalled();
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

  describe('Send to voicemail action (Spec 019 RF-3)', () => {
    it('starts the mailbox without hanging up or recording a miss', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());

      const result = await h.service.sendToVoicemail(CALL_ID, USER);

      expect(result.outcome).toBe('voicemail');
      expect(h.callControl.hangupCall).not.toHaveBeenCalled();
      expect(h.callControl.speak).not.toHaveBeenCalled();
      expect(h.voicemail.start).toHaveBeenCalledWith(CALL_ID, USER, 1);
      expect(h.prisma.call.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ final_status: 'FORWARDED_VOICEMAIL' }),
        }),
      );
      expect(h.prisma.call.update.mock.calls[0][0].data).not.toHaveProperty('ended_at');
    });

    it('is a no-op for a second tap (RF-15)', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());

      await h.service.sendToVoicemail(CALL_ID, USER);
      const second = await h.service.sendToVoicemail(CALL_ID, USER);

      expect(second.outcome).toBe('already_final');
      expect(h.voicemail.start).toHaveBeenCalledTimes(1);
    });

    it('refuses a call that belongs to another user, without disclosing it (RF-27)', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());

      const result = await h.service.sendToVoicemail(CALL_ID, OTHER_USER);

      expect(result.outcome).toBe('not_found');
      expect(h.voicemail.start).not.toHaveBeenCalled();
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

  describe('deadline expiry (RF-8, RF-24; Spec 019 RF-4)', () => {
    it('hands the caller to voicemail instead of hanging up', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());
      h.registry.settle(CALL_ID, 'expired');

      await h.service.handleDeadlineExpired(CALL_ID);

      expect(h.comfortAudio.stopRingback).toHaveBeenCalledWith(CALL_ID);
      expect(h.voicemail.start).toHaveBeenCalledWith(CALL_ID, USER, 1);
      expect(h.callControl.hangupCall).not.toHaveBeenCalled();
      expect(h.prisma.call.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ final_status: 'FORWARDED_VOICEMAIL' }),
        }),
      );
    });

    it('records the mailbox verdict without an end time while the call is live', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());
      h.registry.settle(CALL_ID, 'expired');

      await h.service.handleDeadlineExpired(CALL_ID);

      expect(h.prisma.call.update.mock.calls[0][0].data).not.toHaveProperty('ended_at');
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

  describe('device media failure (Spec 009 RF-21)', () => {
    it('apologises and releases the caller instead of leaving a dead call', async () => {
      const h = harness();
      await h.service.beginScreening(handoff());
      await h.service.answer(CALL_ID, USER);

      const result = await h.service.connectFailed(CALL_ID, USER);

      expect(result.outcome).toBe('failed');
      expect(h.callControl.speak).toHaveBeenCalledWith(
        CALL_ID,
        expect.stringContaining('No pudimos conectar'),
        { clientState: { k: 'apology' } },
      );
      expect(h.prisma.call.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ final_status: 'REJECTED' }),
        }),
      );
    });
  });
});
