import { BadGatewayException, ConflictException, NotFoundException } from '@nestjs/common';

import { CallActionController } from './call-action.controller';
import { AnswerOfferService } from './services/answer-offer.service';

function request(userId = 42) {
  return { user: { user_id: userId } };
}

describe('CallActionController (Spec 009 RF-5, RF-6, RF-11, RF-17, RF-27)', () => {
  let answerOffer: { answer: jest.Mock; decline: jest.Mock };
  let directReception: { declineRinging: jest.Mock; acceptRinging: jest.Mock };
  let controller: CallActionController;

  beforeEach(() => {
    answerOffer = {
      answer: jest.fn().mockResolvedValue({ outcome: 'answered' }),
      decline: jest.fn().mockResolvedValue({ outcome: 'declined' }),
    };
    directReception = {
      declineRinging: jest.fn().mockResolvedValue('not_found'),
      acceptRinging: jest.fn().mockResolvedValue(false),
    };
    controller = new CallActionController(
      answerOffer as unknown as AnswerOfferService,
      directReception as never,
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
});
