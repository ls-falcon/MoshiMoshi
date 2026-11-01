import type { PrismaService } from '../../../prisma/prisma.service';
import type { AssistantScreeningService } from './assistant-screening.service';
import { ScreeningSpeechService } from './screening-speech.service';
import type { TelnyxCallControlService } from './telnyx-call-control.service';
import type { VoicemailService } from './voicemail.service';

const CALL_ID = 'v3:speech-1';
const USER_ID = 7;
const CALL_ROW_ID = 3;

function harness() {
  const prisma = {
    call: { findFirst: jest.fn().mockResolvedValue({ call_id: CALL_ROW_ID }) },
  };
  const callControl = {
    speak: jest.fn().mockResolvedValue(true),
    stopSpeaking: jest.fn().mockResolvedValue(true),
  };
  const assistant = {
    hasSession: jest.fn().mockReturnValue(true),
    resumePrompt: jest.fn().mockResolvedValue(true),
    release: jest.fn().mockResolvedValue(undefined),
  };
  const voicemail = { start: jest.fn().mockResolvedValue(undefined) };
  const answerOffer = { withdrawForMailbox: jest.fn().mockResolvedValue(undefined) };

  const service = new ScreeningSpeechService(
    prisma as unknown as PrismaService,
    callControl as unknown as TelnyxCallControlService,
    assistant as unknown as AssistantScreeningService,
    voicemail as unknown as VoicemailService,
    answerOffer as never,
  );

  return { service, prisma, callControl, assistant, voicemail, answerOffer };
}

describe('ScreeningSpeechService (Spec 021)', () => {
  it('interrupts the assistant in the same speak command (RF-5)', async () => {
    const { service, callControl } = harness();

    const result = await service.speak(CALL_ID, USER_ID, { quickReplyId: 'who_is_calling' });

    expect(result).toEqual({ ok: true, spoken: '¿De parte de quién, por favor?' });
    // One command, so exactly one `call.speak.ended` is emitted for the phrase.
    expect(callControl.speak).toHaveBeenCalledWith(CALL_ID, '¿De parte de quién, por favor?', {
      stopCurrent: true,
    });
  });

  it('sanitizes free text and refuses it when empty or too long (RF-11, RF-12)', async () => {
    const { service, callControl } = harness();

    await expect(
      service.speak(CALL_ID, USER_ID, { text: '  hola \n mundo  ' }),
    ).resolves.toEqual({ ok: true, spoken: 'hola mundo' });
    expect(callControl.speak).toHaveBeenCalledWith(CALL_ID, 'hola mundo', { stopCurrent: true });

    await expect(service.speak(CALL_ID, USER_ID, { text: '   ' })).resolves.toEqual({
      ok: false,
      reason: 'invalid_text',
    });
    await expect(
      service.speak(CALL_ID, USER_ID, { text: 'a'.repeat(101) }),
    ).resolves.toEqual({ ok: false, reason: 'invalid_text' });
  });

  it('refuses a phrase for a call that is not in screening (RF-10)', async () => {
    const { service, assistant } = harness();
    assistant.hasSession.mockReturnValue(false);

    await expect(
      service.speak(CALL_ID, USER_ID, { quickReplyId: 'call_later' }),
    ).resolves.toEqual({ ok: false, reason: 'not_screening' });
  });

  it('refuses a call the requester does not own (RF-17)', async () => {
    const { service, prisma } = harness();
    prisma.call.findFirst.mockResolvedValue(null);

    await expect(
      service.speak(CALL_ID, USER_ID, { quickReplyId: 'call_later' }),
    ).resolves.toEqual({ ok: false, reason: 'not_found' });
  });

  it('reports a refused synthesis without leaving a pending phrase (RF-16)', async () => {
    const { service, callControl, voicemail } = harness();
    callControl.speak.mockResolvedValue(false);

    await expect(
      service.speak(CALL_ID, USER_ID, { quickReplyId: 'call_later' }),
    ).resolves.toEqual({ ok: false, reason: 'synthesis_failed' });

    await expect(service.handleSpeakEnded(CALL_ID)).resolves.toBe(false);
    expect(voicemail.start).not.toHaveBeenCalled();
  });

  it('hands a terminal phrase over to the mailbox when it ends (RF-7)', async () => {
    const { service, voicemail, assistant, answerOffer } = harness();
    await service.speak(CALL_ID, USER_ID, { quickReplyId: 'call_later' });

    await expect(service.handleSpeakEnded(CALL_ID)).resolves.toBe(true);

    expect(voicemail.start).toHaveBeenCalledWith(CALL_ID, USER_ID, CALL_ROW_ID);
    // The mailbox owns the call: the assistant stops and the offer closes.
    expect(assistant.release).toHaveBeenCalledWith(CALL_ID);
    expect(answerOffer.withdrawForMailbox).toHaveBeenCalledWith(CALL_ID);
  });

  it('repeats the interrupted question after an informational phrase (RF-6)', async () => {
    const { service, assistant, voicemail } = harness();
    await service.speak(CALL_ID, USER_ID, { quickReplyId: 'who_is_calling' });

    await expect(service.handleSpeakEnded(CALL_ID)).resolves.toBe(true);

    expect(assistant.resumePrompt).toHaveBeenCalledWith(CALL_ID);
    expect(voicemail.start).not.toHaveBeenCalled();
  });

  it('ignores a speak-ended event it does not own', async () => {
    const { service } = harness();

    await expect(service.handleSpeakEnded(CALL_ID)).resolves.toBe(false);
  });
});
