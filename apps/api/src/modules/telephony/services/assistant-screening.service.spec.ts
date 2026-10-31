import { PrismaService } from '../../../prisma/prisma.service';
import type { AnswerOfferService } from './answer-offer.service';
import type { TelnyxCallControlService } from './telnyx-call-control.service';
import {
  AssistantScreeningService,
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

  return { service, prisma, callControl, answerOffer, updates, config };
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
    expect(callControl.speak).toHaveBeenCalledWith(CALL_ID, expect.stringContaining('nombre y apellido'));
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

  it('broadcasts reason fragments to the decision screen', async () => {
    const { service, updates } = harness();

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleTranscription(CALL_ID, 'ana torres', false);
    await jest.advanceTimersByTimeAsync(SILENCE_WINDOW_MS + 10);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleTranscription(CALL_ID, 'llamo por la factura', false);

    expect(updates.emitScreeningUpdate).toHaveBeenLastCalledWith(
      USER_ID,
      expect.objectContaining({
        type: 'screening_transcript',
        nameMatch: 'MATCH',
        fragments: expect.arrayContaining([
          expect.objectContaining({ text: 'llamo por la factura' }),
        ]),
      }),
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

  it('drops the call after 10 s of phantom silence', async () => {
    const { service, callControl, prisma } = harness();

    await service.start(CALL_ID, USER_ID, 3);
    await service.handleSpeakEnded(CALL_ID);
    await jest.advanceTimersByTimeAsync(PHANTOM_SILENCE_MS + 10);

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
});
