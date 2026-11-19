import { PrismaService } from '../../../prisma/prisma.service';
import type { AnswerOfferService } from './answer-offer.service';
import type { TelnyxCallControlService } from './telnyx-call-control.service';
import {
  AssistantScreeningService,
  BUSY_REASON_WINDOW_MS,
  NAME_MATCH_GRACE_MS,
  PHANTOM_SILENCE_MS,
  REPLY_GATE_TIMEOUT_MS,
  SILENCE_WINDOW_MS,
  SPEAK_END_FALLBACK_MAX_MS,
  SPEAK_END_FALLBACK_MIN_MS,
  compareNames,
  normalizeSpokenName,
  speakEndFallbackMs,
  type ScreeningUpdatePort,
} from './assistant-screening.service';

const CALL_ID = 'v3:assistant-1';
const USER_ID = 7;

function harness(profileName = 'Ana Torres') {
  const prisma = {
    user: {
      findUnique: jest.fn(async () => ({
        first_name: profileName.split(' ')[0] ?? '',
        last_name: profileName.split(' ').slice(1).join(' '),
      })),
    },
    call: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    screening: {
      upsert: jest.fn().mockResolvedValue({}),
    },
  };
  const callControl = {
    startTranscription: jest.fn().mockResolvedValue(true),
    stopTranscription: jest.fn().mockResolvedValue(true),
    speak: jest.fn().mockResolvedValue(true),
    hangupCall: jest.fn().mockResolvedValue(true),
  };
  const answerOffer = {
    beginScreening: jest.fn().mockResolvedValue(undefined),
    extendOffer: jest.fn().mockReturnValue(new Date('2026-01-01T00:00:20.000Z')),
    // Spec 021: the assistant releases itself when the offer is gone.
    hasOpenOffer: jest.fn().mockReturnValue(true),
  };
  const updates = {
    emitScreeningUpdate: jest.fn().mockResolvedValue(true),
  };
  const config = {
    get: jest.fn().mockReturnValue(undefined),
  };
  const profiles = { getProfile: jest.fn().mockResolvedValue('AVAILABLE') };
  const voicemail = {
    start: jest.fn().mockResolvedValue(undefined),
    setTranscriptionActive: jest.fn(),
  };

  const service = new AssistantScreeningService(
    prisma as unknown as PrismaService,
    callControl as unknown as TelnyxCallControlService,
    answerOffer as unknown as AnswerOfferService,
    updates as unknown as ScreeningUpdatePort,
    profiles as never,
    voicemail as never,
    config as never,
  );

  return { service, prisma, callControl, answerOffer, updates, config, profiles, voicemail };
}

describe('compareNames (Spec 018 RF-3, RF-4)', () => {
  it('normalizes accents, case and punctuation', () => {
    expect(normalizeSpokenName('  ANA, Tórres! ')).toBe('ana torres');
  });

  it('matches the full profile name in any order', () => {
    expect(compareNames('soy ana torres', 'Ana Torres')).toBe('MATCH');
    expect(compareNames('torres ana', 'Ana Torres')).toBe('MATCH');
  });

  it('reports a mismatch when a token is missing', () => {
    expect(compareNames('ana', 'Ana Torres')).toBe('MISMATCH');
  });

  it('reports unknown for silence or an empty profile', () => {
    expect(compareNames('', 'Ana Torres')).toBe('UNKNOWN');
    expect(compareNames('ana torres', '')).toBe('UNKNOWN');
  });
});

describe('AssistantScreeningService (Spec 018)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('starts transcription and speaks the name greeting', async () => {
    const { service, callControl, voicemail } = harness();

    await service.start(CALL_ID, USER_ID, 3);

    expect(callControl.startTranscription).toHaveBeenCalledWith(CALL_ID);
    expect(voicemail.setTranscriptionActive).toHaveBeenCalledWith(CALL_ID, true);
    expect(callControl.speak).toHaveBeenCalledWith(
      CALL_ID,
      expect.stringContaining('nombre y apellido'),
      expect.objectContaining({
        clientState: expect.objectContaining({ k: 'prompt', s: 'name' }),
      }),
    );
  });

  it('compares the name, always notifies, and asks the reason', async () => {
    const { service, callControl, answerOffer } = harness();

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleTranscription(CALL_ID, 'soy ana torres', false);
    await jest.advanceTimersByTimeAsync(SILENCE_WINDOW_MS + 10);

    expect(answerOffer.beginScreening).toHaveBeenCalledWith(
      expect.objectContaining({ callControlId: CALL_ID, nameMatch: 'MATCH' }),
    );
    expect(callControl.speak).toHaveBeenLastCalledWith(
      CALL_ID,
      expect.stringContaining('motivo'),
      expect.objectContaining({
        clientState: expect.objectContaining({ k: 'prompt', s: 'reason' }),
      }),
    );
  });

  it('persists the prompt, name match and transcript with the call', async () => {
    const { service, prisma } = harness();

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleTranscription(CALL_ID, 'soy ana torres', false);
    await jest.advanceTimersByTimeAsync(SILENCE_WINDOW_MS + 10);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleTranscription(CALL_ID, 'llamo por la factura', false);

    expect(prisma.screening.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { call_id: 3 },
        update: expect.objectContaining({
          full_transcript: expect.stringContaining('ana torres'),
          name_match: 'MATCH',
        }),
      }),
    );
  });

  it('notifies with MISMATCH and keeps the call offerable', async () => {
    const { service, answerOffer } = harness();

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleTranscription(CALL_ID, 'no sé', false);
    await jest.advanceTimersByTimeAsync(SILENCE_WINDOW_MS + 10);

    expect(answerOffer.beginScreening).toHaveBeenCalledWith(
      expect.objectContaining({ nameMatch: 'MISMATCH' }),
    );
  });

  it('drops a prompt echo while keeping the caller name', async () => {
    const { service, updates } = harness();

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);

    await service.handleTranscription(CALL_ID, 'Hola', false);
    await service.handleTranscription(CALL_ID, 'ana torres', false);

    expect(updates.emitScreeningUpdate).toHaveBeenLastCalledWith(
      USER_ID,
      expect.objectContaining({
        fragments: [expect.objectContaining({ text: 'ana torres' })],
      }),
    );
  });

  it('broadcasts reason fragments to the decision screen and restarts the offer window', async () => {
    const { service, updates, answerOffer } = harness();

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleTranscription(CALL_ID, 'ana torres', false);
    await jest.advanceTimersByTimeAsync(SILENCE_WINDOW_MS + 10);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleTranscription(CALL_ID, 'llamo por la factura', false);

    expect(answerOffer.extendOffer).toHaveBeenCalledWith(CALL_ID);
    expect(updates.emitScreeningUpdate).toHaveBeenLastCalledWith(
      USER_ID,
      expect.objectContaining({
        type: 'screening_transcript',
        nameMatch: 'MATCH',
        deadlineAtMs: new Date('2026-01-01T00:00:20.000Z').getTime(),
        fragments: expect.arrayContaining([
          expect.objectContaining({ text: 'llamo por la factura' }),
        ]),
      }),
    );
  });

  it('drops the reason-prompt echo but keeps a sentence that contains it', async () => {
    const { service, updates } = harness();

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleTranscription(CALL_ID, 'ana torres', false);
    await jest.advanceTimersByTimeAsync(SILENCE_WINDOW_MS + 10);
    await service.handleSpeakEnded(CALL_ID);

    await service.handleTranscription(CALL_ID, 'Gracias', false);
    await service.handleTranscription(CALL_ID, 'Gracias, llamo por la factura', false);

    const calls = (updates.emitScreeningUpdate as jest.Mock).mock.calls;
    const payload = calls[calls.length - 1][1] as {
      fragments: { text: string }[];
    };
    expect(payload.fragments.map((fragment) => fragment.text)).not.toContain('Gracias');
    expect(payload.fragments.map((fragment) => fragment.text)).toContain(
      'Gracias, llamo por la factura',
    );
  });

  it('honours a configurable silence window', async () => {
    const { service, config, answerOffer } = harness();
    config.get.mockImplementation((key: string) =>
      key === 'TELNYX_NAME_SILENCE_MS' ? '8000' : undefined,
    );

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    // A name that does not match yet keeps the full window under test.
    await service.handleTranscription(CALL_ID, 'ana', false);
    await jest.advanceTimersByTimeAsync(5_100);
    expect(answerOffer.beginScreening).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(3_000);
    expect(answerOffer.beginScreening).toHaveBeenCalledTimes(1);
  });

  it('drops the call after the 5 s answer window and 10 s of phantom silence', async () => {
    const { service, callControl, prisma } = harness();

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);

    // Spec 005 RF-2: the answer window runs first; silence there does not drop
    // the call by itself.
    await jest.advanceTimersByTimeAsync(SILENCE_WINDOW_MS - 100);
    expect(callControl.hangupCall).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(100 + PHANTOM_SILENCE_MS + 10);

    expect(callControl.hangupCall).toHaveBeenCalledWith(CALL_ID);
    expect(prisma.call.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ final_status: 'PHANTOM_SILENCE' }),
      }),
    );
  });

  it('does not drop the call when the caller spoke', async () => {
    const { service, callControl } = harness();

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleTranscription(CALL_ID, 'ana', false);
    await jest.advanceTimersByTimeAsync(PHANTOM_SILENCE_MS + 10);

    expect(callControl.hangupCall).not.toHaveBeenCalled();
  });

  it('records CALLER_ABANDONED when the caller drops before an offer (Spec 005 RF-6)', async () => {
    const { service, prisma } = harness();

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleHangup(CALL_ID);

    expect(prisma.call.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ final_status: 'CALLER_ABANDONED' }),
      }),
    );
  });

  it('leaves the verdict to the offer once one exists (Spec 009 RF-12)', async () => {
    const { service, prisma, answerOffer } = harness();

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleTranscription(CALL_ID, 'ana torres', false);
    await jest.advanceTimersByTimeAsync(SILENCE_WINDOW_MS + 10);
    expect(answerOffer.beginScreening).toHaveBeenCalled();

    await service.handleHangup(CALL_ID);

    expect(prisma.call.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ final_status: 'CALLER_ABANDONED' }),
      }),
    );
  });

  it('falls through to the offer when STT cannot start, never hangs up (Spec 005 RF-9)', async () => {
    const { service, callControl, answerOffer, voicemail } = harness();
    callControl.startTranscription.mockResolvedValue(false);

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    await jest.advanceTimersByTimeAsync(PHANTOM_SILENCE_MS + SILENCE_WINDOW_MS + 100);

    expect(answerOffer.beginScreening).toHaveBeenCalledWith(
      expect.objectContaining({ nameMatch: 'UNKNOWN' }),
    );
    expect(voicemail.setTranscriptionActive).toHaveBeenCalledWith(CALL_ID, false);
    expect(callControl.hangupCall).not.toHaveBeenCalled();
  });

  it('withholds the offer and mails a BUSY caller after the reason prompt (Spec 022 RF-3, RF-4)', async () => {
    const { service, profiles, answerOffer, voicemail, callControl } = harness();
    profiles.getProfile.mockResolvedValue('BUSY');

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleTranscription(CALL_ID, 'no recuerdo', false);
    await jest.advanceTimersByTimeAsync(SILENCE_WINDOW_MS + 10);

    expect(answerOffer.beginScreening).not.toHaveBeenCalled();
    // The reason prompt has to finish before the mailbox window opens.
    await service.handleSpeakEnded(CALL_ID);
    await jest.advanceTimersByTimeAsync(BUSY_REASON_WINDOW_MS + 10);

    expect(voicemail.start).toHaveBeenCalledWith(CALL_ID, USER_ID, 3);
    expect(callControl.hangupCall).not.toHaveBeenCalled();
  });

  /**
   * Spec 018 RF-5 (2026-11-04): the caller used to wait out the 5 s window *and*
   * the offer provisioning before hearing the reason question.
   */
  describe('name finalization latency (Spec 018 RF-5)', () => {
    it('asks the reason question before provisioning the offer', async () => {
      const { service, callControl, answerOffer } = harness();

      await service.start(CALL_ID, USER_ID, 3);
      await service.handleSpeakEnded(CALL_ID);
      await service.handleTranscription(CALL_ID, 'ana torres', false);
      await jest.advanceTimersByTimeAsync(NAME_MATCH_GRACE_MS + 10);

      const speakOrder = callControl.speak.mock.invocationCallOrder;
      expect(answerOffer.beginScreening).toHaveBeenCalledTimes(1);
      expect(speakOrder[speakOrder.length - 1]).toBeLessThan(
        answerOffer.beginScreening.mock.invocationCallOrder[0],
      );
    });

    it('finalizes a matching name without waiting for the silence window', async () => {
      const { service, answerOffer } = harness();

      await service.start(CALL_ID, USER_ID, 3);
      await service.handleSpeakEnded(CALL_ID);
      await service.handleTranscription(CALL_ID, 'ana torres', false);
      await jest.advanceTimersByTimeAsync(NAME_MATCH_GRACE_MS + 10);

      expect(answerOffer.beginScreening).toHaveBeenCalledTimes(1);
    });

    it('keeps the full window while the name does not match yet', async () => {
      const { service, answerOffer } = harness();

      await service.start(CALL_ID, USER_ID, 3);
      await service.handleSpeakEnded(CALL_ID);
      await service.handleTranscription(CALL_ID, 'ana', false);
      await jest.advanceTimersByTimeAsync(NAME_MATCH_GRACE_MS + 10);
      expect(answerOffer.beginScreening).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(SILENCE_WINDOW_MS);
      expect(answerOffer.beginScreening).toHaveBeenCalledTimes(1);
    });

    it('hands the caller to the mailbox when the offer cannot be created', async () => {
      const { service, answerOffer, voicemail } = harness();
      answerOffer.beginScreening.mockRejectedValue(new Error('push failed'));

      await service.start(CALL_ID, USER_ID, 3);
      await service.handleSpeakEnded(CALL_ID);
      await service.handleTranscription(CALL_ID, 'ana torres', false);
      await jest.advanceTimersByTimeAsync(NAME_MATCH_GRACE_MS + 10);

      expect(voicemail.start).toHaveBeenCalledWith(CALL_ID, USER_ID, 3);
      expect(service.hasSession(CALL_ID)).toBe(false);
    });
  });

  /**
   * Spec 021 (2026-11-03 revision): the name stage is mandatory, an injected
   * phrase holds the next submission until the caller replies, and the reason
   * window opens without repeating the question.
   */
  describe('injection gating (RF-6, RF-9, RF-22, RF-23, RF-24)', () => {
    /** Drives the session to the open reason window the user sees as the offer. */
    async function reachReasonWindow(service: AssistantScreeningService): Promise<void> {
      await service.start(CALL_ID, USER_ID, 3);
      await service.handleSpeakEnded(CALL_ID);
      await service.handleTranscription(CALL_ID, 'ana torres', false);
      await jest.advanceTimersByTimeAsync(SILENCE_WINDOW_MS + 10);
      await service.handleSpeakEnded(CALL_ID);
    }

    /** Stops just before the reason question ends, which is when a phrase interrupts it. */
    async function reachPlayingReason(service: AssistantScreeningService): Promise<void> {
      await service.start(CALL_ID, USER_ID, 3);
      await service.handleSpeakEnded(CALL_ID);
      await service.handleTranscription(CALL_ID, 'ana torres', false);
      await jest.advanceTimersByTimeAsync(SILENCE_WINDOW_MS + 10);
    }

    it('refuses a phrase while the name question is being asked and answered', async () => {
      const { service } = harness();

      await service.start(CALL_ID, USER_ID, 3);
      expect(service.canInjectPhrase(CALL_ID)).toEqual({
        allowed: false,
        reason: 'name_stage',
      });

      await service.handleSpeakEnded(CALL_ID);
      expect(service.canInjectPhrase(CALL_ID)).toEqual({
        allowed: false,
        reason: 'name_stage',
      });
    });

    it('accepts a phrase once the reason stage is open', async () => {
      const { service } = harness();

      await reachReasonWindow(service);

      expect(service.canInjectPhrase(CALL_ID)).toEqual({ allowed: true });
    });

    it('holds the next phrase until the caller replies after the phrase ended (RF-24)', async () => {
      const { service } = harness();
      await reachReasonWindow(service);

      service.beginInjection(CALL_ID, '¿De parte de quién, por favor?');
      expect(service.canInjectPhrase(CALL_ID)).toEqual({
        allowed: false,
        reason: 'awaiting_reply',
      });

      // A fragment heard while the phrase is still playing does not open the gate.
      await service.handleTranscription(CALL_ID, 'de parte de ana', true);
      expect(service.canInjectPhrase(CALL_ID)).toEqual({
        allowed: false,
        reason: 'awaiting_reply',
      });

      service.markInjectionPhraseEnded(CALL_ID);
      expect(service.canInjectPhrase(CALL_ID)).toEqual({ allowed: true });
    });

    it('opens the gate when the phrase ended before the caller replied', async () => {
      const { service } = harness();
      await reachReasonWindow(service);

      service.beginInjection(CALL_ID, '¿De parte de quién, por favor?');
      service.markInjectionPhraseEnded(CALL_ID);
      expect(service.canInjectPhrase(CALL_ID)).toEqual({
        allowed: false,
        reason: 'awaiting_reply',
      });

      await service.handleTranscription(CALL_ID, 'de parte de ana', true);
      expect(service.canInjectPhrase(CALL_ID)).toEqual({ allowed: true });
    });

    it('skips the reply wait when transcription is unavailable (RF-25)', async () => {
      const { service, callControl } = harness();
      callControl.startTranscription.mockResolvedValue(false);

      await service.start(CALL_ID, USER_ID, 3);
      expect(service.hasSpeech(CALL_ID)).toBe(false);
    });

    it('opens the reason window without speaking when the question is interrupted (RF-23)', async () => {
      const { service, callControl, answerOffer, updates } = harness();

      await service.start(CALL_ID, USER_ID, 3);
      await service.handleSpeakEnded(CALL_ID);
      await service.handleTranscription(CALL_ID, 'ana torres', false);
      await jest.advanceTimersByTimeAsync(SILENCE_WINDOW_MS + 10);
      const speaksBefore = callControl.speak.mock.calls.length;

      await service.markPromptSuperseded(CALL_ID);

      expect(callControl.speak).toHaveBeenCalledTimes(speaksBefore);
      expect(answerOffer.extendOffer).toHaveBeenCalledWith(CALL_ID);
      // The window is open, so the caller's next words are accepted.
      expect(service.canInjectPhrase(CALL_ID)).toEqual({ allowed: true });
      expect(updates.emitScreeningUpdate).toHaveBeenCalled();
    });

    it('releases the session when the mailbox owns a closed offer', async () => {
      const { service, answerOffer } = harness();
      await reachReasonWindow(service);
      answerOffer.hasOpenOffer.mockReturnValue(false);

      await service.handleTranscription(CALL_ID, 'dejo un mensaje', true);

      expect(service.hasSession(CALL_ID)).toBe(false);
      // The fragment never reached the screening transcript.
      expect(service.hasSpeech(CALL_ID)).toBe(false);
    });

    /**
     * Phase 2, decided from a live call: an interrupted question reports its own
     * `call.speak.ended` first, stamped with the newest `client_state`, so the
     * token cannot tell it apart from the phrase. The count can.
     */
    it('ignores the interrupted question end and counts the phrase end', async () => {
      const { service } = harness();
      await reachPlayingReason(service);

      service.beginInjection(CALL_ID, '¿De parte de quién, por favor?');
      await service.markPromptSuperseded(CALL_ID);

      expect(service.markInjectionPhraseEnded(CALL_ID, 'evt-question')).toBe(false);
      expect(service.markInjectionPhraseEnded(CALL_ID, 'evt-phrase')).toBe(true);
      // No reply yet, so the gate stays shut even though the phrase ended.
      expect(service.canInjectPhrase(CALL_ID)).toEqual({
        allowed: false,
        reason: 'awaiting_reply',
      });

      await service.handleTranscription(CALL_ID, 'de parte de ana', true);
      expect(service.canInjectPhrase(CALL_ID)).toEqual({ allowed: true });
    });

    it('counts a retried delivery only once', async () => {
      const { service } = harness();
      await reachPlayingReason(service);

      service.beginInjection(CALL_ID, '¿De parte de quién, por favor?');

      expect(service.markInjectionPhraseEnded(CALL_ID, 'evt-question')).toBe(false);
      expect(service.markInjectionPhraseEnded(CALL_ID, 'evt-question')).toBe(false);
      expect(service.markInjectionPhraseEnded(CALL_ID, 'evt-phrase')).toBe(true);
    });

    it('takes the first end as the phrase when no question was interrupted', async () => {
      const { service } = harness();
      await reachReasonWindow(service);

      service.beginInjection(CALL_ID, '¿De parte de quién, por favor?');

      expect(service.markInjectionPhraseEnded(CALL_ID, 'evt-phrase')).toBe(true);
    });

    it('opens the gate by fallback when the phrase event never arrives', async () => {
      const { service } = harness();
      await reachPlayingReason(service);

      const phrase = '¿De parte de quién, por favor?';
      service.beginInjection(CALL_ID, phrase);
      await service.markPromptSuperseded(CALL_ID);
      await service.handleTranscription(CALL_ID, 'de parte de ana', true);
      expect(service.canInjectPhrase(CALL_ID)).toEqual({
        allowed: false,
        reason: 'awaiting_reply',
      });

      await jest.advanceTimersByTimeAsync(speakEndFallbackMs(phrase) + 2_100);

      expect(service.canInjectPhrase(CALL_ID)).toEqual({ allowed: true });
    });

    it('restarts the window on every caller fragment once the user has used the assistant', async () => {
      const { service, answerOffer } = harness();
      await reachReasonWindow(service);
      await service.handleTranscription(CALL_ID, 'primera', true);
      answerOffer.extendOffer.mockClear();

      service.beginInjection(CALL_ID, '¿De parte de quién, por favor?');
      await service.handleTranscription(CALL_ID, 'de parte de ana', true);

      expect(answerOffer.extendOffer).toHaveBeenCalledWith(CALL_ID);
    });

    it('leaves later fragments alone when the user never used the assistant', async () => {
      const { service, answerOffer } = harness();
      await reachReasonWindow(service);
      await service.handleTranscription(CALL_ID, 'primera', true);
      answerOffer.extendOffer.mockClear();

      await service.handleTranscription(CALL_ID, 'segunda', true);

      expect(answerOffer.extendOffer).not.toHaveBeenCalled();
    });

    it('opens the reply gate after 10 seconds of caller silence (RF-24)', async () => {
      const { service } = harness();
      await reachReasonWindow(service);
      service.beginInjection(CALL_ID, '¿De parte de quién, por favor?');
      service.markInjectionPhraseEnded(CALL_ID, 'evt-phrase');
      expect(service.canInjectPhrase(CALL_ID)).toEqual({
        allowed: false,
        reason: 'awaiting_reply',
      });

      await jest.advanceTimersByTimeAsync(REPLY_GATE_TIMEOUT_MS + 10);

      expect(service.canInjectPhrase(CALL_ID)).toEqual({ allowed: true });
    });
  });

  /**
   * Spec 021: the fallback used to be a 4 s constant, shorter than the reason
   * prompt, so every call opened its window early and logged a false warning.
   */
  describe('speak-end fallback (Spec 021)', () => {
    it('follows the prompt length between the two bounds', () => {
      expect(speakEndFallbackMs('')).toBe(SPEAK_END_FALLBACK_MIN_MS);
      expect(speakEndFallbackMs('Hola')).toBe(SPEAK_END_FALLBACK_MIN_MS);

      const reason =
        'Gracias. Ahora dime, por favor, ¿cuál es el motivo de tu llamada? Tómate tu tiempo, te escucho.';
      const budget = speakEndFallbackMs(reason);
      expect(budget).toBeGreaterThan(SPEAK_END_FALLBACK_MIN_MS);
      expect(budget).toBeLessThan(SPEAK_END_FALLBACK_MAX_MS);

      expect(speakEndFallbackMs('x'.repeat(10_000))).toBe(SPEAK_END_FALLBACK_MAX_MS);
    });
  });
});
