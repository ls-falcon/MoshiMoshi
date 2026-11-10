import { BadGatewayException, ConflictException, NotFoundException } from '@nestjs/common';

import { CallActionController } from './call-action.controller';
import { AnswerOfferService } from './services/answer-offer.service';

function request(userId = 42) {
  return { user: { user_id: userId } };
}

describe('CallActionController (Spec 009 RF-5, RF-6, RF-11, RF-17, RF-27)', () => {
  let answerOffer: {
    answer: jest.Mock;
    decline: jest.Mock;
    openOfferFor: jest.Mock;
  };
  let directReception: { declineRinging: jest.Mock; acceptRinging: jest.Mock };
  let screening: { snapshotFor: jest.Mock };
  let controller: CallActionController;

  beforeEach(() => {
    answerOffer = {
      answer: jest.fn().mockResolvedValue({ outcome: 'answered' }),
      decline: jest.fn().mockResolvedValue({ outcome: 'declined' }),
      openOfferFor: jest.fn().mockReturnValue(null),
    };
    directReception = {
      declineRinging: jest.fn().mockResolvedValue('not_found'),
      acceptRinging: jest.fn().mockResolvedValue(false),
    };
    screening = { snapshotFor: jest.fn().mockReturnValue(null) };
    controller = new CallActionController(
      answerOffer as unknown as AnswerOfferService,
      directReception as never,
      screening as never,
    );
  });

  it('answers with the token subject (RF-5, RF-27) and no client leg data', async () => {
    const result = await controller.answer('v3:call-1', request(42));

    expect(result.statusCode).toBe(200);
    expect(result.data.outcome).toBe('answered');
    expect(answerOffer.answer).toHaveBeenCalledWith('v3:call-1', 42);
  });

  it('declines with the token subject (RF-6, RF-27)', async () => {
    const result = await controller.decline('v3:call-1', request(42));

    expect(result.data.outcome).toBe('declined');
    expect(answerOffer.decline).toHaveBeenCalledWith('v3:call-1', 42);  });

  it('maps a call that is not the user\'s to 404 (RF-27)', async () => {
    answerOffer.decline.mockResolvedValue({ outcome: 'not_found' });

    await expect(
      controller.decline('v3:call-1', request(42)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('accepts a directly ringing call without an offer (Spec 017 RF-5)', async () => {
    answerOffer.answer.mockResolvedValue({ outcome: 'not_found' });
    directReception.acceptRinging.mockResolvedValue(true);

    const result = await controller.answer('v3:call-1', request(42));

    expect(result.statusCode).toBe(200);
    expect(result.data).toEqual({ outcome: 'answered' });
    expect(directReception.acceptRinging).toHaveBeenCalledWith('v3:call-1', 42);
  });

  it('declines a directly ringing call through the mailbox (Spec 017 RF-7)', async () => {    answerOffer.decline.mockResolvedValue({ outcome: 'not_found' });
    directReception.declineRinging.mockResolvedValue('voicemail');

    const result = await controller.decline('v3:call-1', request(42));

    expect(result.statusCode).toBe(200);
    expect(result.data).toEqual({ outcome: 'voicemail' });
    expect(directReception.declineRinging).toHaveBeenCalledWith('v3:call-1', 42);
  });

  it('maps an already-final offer to 409 (RF-11)', async () => {
    answerOffer.answer.mockResolvedValue({ outcome: 'already_final' });

    await expect(
      controller.answer('v3:call-1', request(42)),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('maps a failed bridge to 502 (RF-5)', async () => {
    answerOffer.answer.mockResolvedValue({ outcome: 'bridge_failed', reason: 'telnyx_rejected' });

    await expect(
      controller.answer('v3:call-1', request(42)),
    ).rejects.toBeInstanceOf(BadGatewayException);
  });

  describe('active screening snapshot (Spec 009 RF-8)', () => {
    it('answers null when nothing is waiting', async () => {
      const result = await controller.activeScreening(request(42));

      expect(result.data).toBeNull();
      expect(answerOffer.openOfferFor).toHaveBeenCalledWith(42);
    });

    it('merges the open offer with the live screening state', async () => {
      answerOffer.openOfferFor.mockReturnValue({
        callControlId: 'v3:call-1',
        userId: 42,
        originNumber: '+51987654321',
        offeredAt: '2026-11-09T18:07:56.000Z',
        deadlineAt: '2026-11-09T18:08:15.542Z',
        state: 'offered',
        nameMatch: 'MATCH',
        callerIdentity: {
          carrier: 'Movistar Perú',
          lineType: 'MOBILE',
          riskScore: 4,
          riskLevel: 'LOW',
        },
      });
      screening.snapshotFor.mockReturnValue({
        type: 'screening_transcript',
        callControlId: 'v3:call-1',
        nameMatch: 'MATCH',
        fragments: [
          { text: 'Quiero hablar con el señor Luis Falcón.', sequence: 0 },
          { text: 'Quiero venderme un televisor Samsung.', sequence: 1 },
        ],
      });

      const result = await controller.activeScreening(request(42));

      expect(result.data).toEqual({
        callControlId: 'v3:call-1',
        callerNumber: '+51987654321',
        startedAtMs: Date.parse('2026-11-09T18:07:56.000Z'),
        deadlineAtMs: Date.parse('2026-11-09T18:08:15.542Z'),
        nameMatch: 'MATCH',
        callerIdentity: {
          carrier: 'Movistar Perú',
          lineType: 'MOBILE',
          riskScore: 4,
          riskLevel: 'LOW',
        },
        transcript:
          'Quiero hablar con el señor Luis Falcón. Quiero venderme un televisor Samsung.',
        fragments: [
          { text: 'Quiero hablar con el señor Luis Falcón.', sequence: 0 },
          { text: 'Quiero venderme un televisor Samsung.', sequence: 1 },
        ],
      });
      expect(screening.snapshotFor).toHaveBeenCalledWith('v3:call-1');
    });
  });
});
