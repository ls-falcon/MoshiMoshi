import { PrismaService } from '../../../prisma/prisma.service';
import type { AnswerOfferService } from './answer-offer.service';
import type { TelnyxCallControlService } from './telnyx-call-control.service';
import {
  AssistantScreeningService,
  BUSY_REASON_WINDOW_MS,
  PHANTOM_SILENCE_MS,
  SILENCE_WINDOW_MS,
  compareNames,
  normalizeSpokenName,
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
  };
  const updates = {
    emitScreeningUpdate: jest.fn().mockResolvedValue(true),
  };
  const config = {
    get: jest.fn().mockReturnValue(undefined),
  };
  const profiles = { getProfile: jest.fn().mockResolvedValue('AVAILABLE') };
  const voicemail = { start: jest.fn().mockResolvedValue(undefined) };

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
    const { service, callControl } = harness();

    await service.start(CALL_ID, USER_ID, 3);

    expect(callControl.startTranscription).toHaveBeenCalledWith(CALL_ID);
    expect(callControl.speak).toHaveBeenCalledWith(
      CALL_ID,
      expect.stringContaining('a quién quieres contactar'),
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
    expect(callControl.speak).toHaveBeenLastCalledWith(CALL_ID, expect.stringContaining('motivo'));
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
    await service.handleTranscription(CALL_ID, 'ana torres', false);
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
    const { service, callControl, answerOffer } = harness();
    callControl.startTranscription.mockResolvedValue(false);

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    await jest.advanceTimersByTimeAsync(PHANTOM_SILENCE_MS + SILENCE_WINDOW_MS + 100);

    expect(answerOffer.beginScreening).toHaveBeenCalledWith(
      expect.objectContaining({ nameMatch: 'UNKNOWN' }),
    );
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
});
