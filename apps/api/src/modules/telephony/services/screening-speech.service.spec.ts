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
    canInjectPhrase: jest.fn().mockReturnValue({ allowed: true }),
    markPromptSuperseded: jest.fn().mockResolvedValue(undefined),
    beginInjection: jest.fn(),
    markInjectionPhraseEnded: jest.fn().mockReturnValue(true),
    extendForInteraction: jest.fn().mockResolvedValue(undefined),
    release: jest.fn().mockResolvedValue(undefined),
    // Spec 021 (diagnostic): the phrase's utterance token.
    injectionToken: jest.fn().mockReturnValue({ k: 'inject', n: 2 }),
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
    const { service, callControl, assistant } = harness();

    const result = await service.speak(CALL_ID, USER_ID, { quickReplyId: 'who_is_calling' });

    expect(result).toEqual({ ok: true, spoken: '¿De parte de quién, por favor?' });
    // One command, so exactly one `call.speak.ended` is emitted for the phrase.
    expect(callControl.speak).toHaveBeenCalledWith(CALL_ID, '¿De parte de quién, por favor?', {
      stopCurrent: true,
      clientState: { k: 'inject', n: 2 },
    });
    // RF-23, RF-9: the window opens now and the next phrase waits for the reply.
    expect(assistant.beginInjection).toHaveBeenCalledWith(
      CALL_ID,
      '¿De parte de quién, por favor?',
    );
    expect(assistant.markPromptSuperseded).toHaveBeenCalledWith(CALL_ID);
    // Spec 009 RF-24: the phrase restarts the decision window.
    expect(assistant.extendForInteraction).toHaveBeenCalledWith(CALL_ID);
  });

  it('sanitizes free text and refuses it when empty or too long (RF-11, RF-12)', async () => {
    const { service, callControl } = harness();

    await expect(
      service.speak(CALL_ID, USER_ID, { text: '  hola \n mundo  ' }),
    ).resolves.toEqual({ ok: true, spoken: 'hola mundo' });
    expect(callControl.speak).toHaveBeenCalledWith(CALL_ID, 'hola mundo', {
      stopCurrent: true,
      clientState: { k: 'inject', n: 2 },
    });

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
    // The phrase start already restarted the window; this asserts the end does not.
    assistant.extendForInteraction.mockClear();

    await expect(service.handleSpeakEnded(CALL_ID)).resolves.toBe(true);

    expect(voicemail.start).toHaveBeenCalledWith(CALL_ID, USER_ID, CALL_ROW_ID);
    // The mailbox owns the call: the assistant stops and the offer closes.
    expect(assistant.release).toHaveBeenCalledWith(CALL_ID);
    expect(answerOffer.withdrawForMailbox).toHaveBeenCalledWith(CALL_ID);
    // A terminal phrase ends the screening, so there is no window to restart.
    expect(assistant.extendForInteraction).not.toHaveBeenCalled();
  });

  it('does not repeat the question after an informational phrase (RF-6)', async () => {
    const { service, assistant, voicemail, callControl } = harness();
    await service.speak(CALL_ID, USER_ID, { quickReplyId: 'who_is_calling' });
    assistant.extendForInteraction.mockClear();

    await expect(service.handleSpeakEnded(CALL_ID, 'evt-phrase')).resolves.toBe(true);

    expect(assistant.markInjectionPhraseEnded).toHaveBeenCalledWith(CALL_ID, 'evt-phrase');
    expect(voicemail.start).not.toHaveBeenCalled();
    // Exactly one speak: the phrase. Nothing is re-spoken afterwards.
    expect(callControl.speak).toHaveBeenCalledTimes(1);
    // Spec 009 RF-24: the window restarts from the phrase end.
    expect(assistant.extendForInteraction).toHaveBeenCalledWith(CALL_ID);
  });

  it('keeps the pending phrase when the ended belongs to the interrupted question', async () => {
    const { service, assistant, voicemail } = harness();
    await service.speak(CALL_ID, USER_ID, { quickReplyId: 'call_later' });

    // Phase 2: the cancelled question's own end arrives first.
    assistant.markInjectionPhraseEnded.mockReturnValueOnce(false);
    await expect(service.handleSpeakEnded(CALL_ID, 'evt-question')).resolves.toBe(true);
    expect(voicemail.start).not.toHaveBeenCalled();

    // The phrase's own end is the one that hands over.
    await expect(service.handleSpeakEnded(CALL_ID, 'evt-phrase')).resolves.toBe(true);
    expect(voicemail.start).toHaveBeenCalledWith(CALL_ID, USER_ID, CALL_ROW_ID);
  });

  it('refuses a phrase during the name stage (RF-22)', async () => {
    const { service, callControl, assistant } = harness();
    assistant.canInjectPhrase.mockReturnValue({ allowed: false, reason: 'name_stage' });

    await expect(
      service.speak(CALL_ID, USER_ID, { quickReplyId: 'who_is_calling' }),
    ).resolves.toEqual({ ok: false, reason: 'name_stage' });
    expect(callControl.speak).not.toHaveBeenCalled();
  });

  it('refuses a second phrase until the caller replies (RF-9)', async () => {
    const { service, callControl, assistant } = harness();
    assistant.canInjectPhrase.mockReturnValue({ allowed: false, reason: 'awaiting_reply' });

    await expect(
      service.speak(CALL_ID, USER_ID, { quickReplyId: 'who_is_calling' }),
    ).resolves.toEqual({ ok: false, reason: 'awaiting_reply' });
    expect(callControl.speak).not.toHaveBeenCalled();
  });

  it('ignores a speak-ended event it does not own', async () => {
    const { service } = harness();

    await expect(service.handleSpeakEnded(CALL_ID)).resolves.toBe(false);
  });
});
