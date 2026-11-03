import type { PrismaService } from '../../../prisma/prisma.service';
import type {
  AssistantScreeningService,
  ScreeningUpdatePort,
} from './assistant-screening.service';
import { DeepfakeScreeningService, ROBOCALL_BLOCKED_STATUS } from './deepfake-screening.service';
import type { TelnyxCallControlService } from './telnyx-call-control.service';

const CALL_ID = 'v3:deepfake-1';
const CALL_ROW_ID = 3;
const USER_ID = 7;

function harness() {
  const call = {
    call_id: CALL_ROW_ID,
    user_id: USER_ID,
    final_status: 'ANSWERED',
  };
  const prisma = {
    call: {
      findUnique: jest.fn().mockResolvedValue(call),
      update: jest.fn().mockResolvedValue(call),
    },
    screening: {
      upsert: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue({ name_match: 'MATCH' }),
    },
  };
  const callControl = { hangupCall: jest.fn().mockResolvedValue(true) };
  const updates: ScreeningUpdatePort = { emitScreeningUpdate: jest.fn().mockResolvedValue(true) };
  const assistant = {
    hasSpeech: jest.fn().mockReturnValue(false),
  };

  const service = new DeepfakeScreeningService(
    prisma as unknown as PrismaService,
    callControl as unknown as TelnyxCallControlService,
    updates,
    assistant as unknown as AssistantScreeningService,
  );

  return { service, prisma, callControl, updates, assistant };
}

describe('DeepfakeScreeningService (Spec 006)', () => {
  it('hangs up and records ROBOCALL_BLOCKED on a confident synthetic voice (RF-3)', async () => {
    const { service, prisma, callControl } = harness();

    await service.handleResult(CALL_ID, {
      result: 'fake',
      score: 0.92,
      consistency: 95,
      errorMessage: null,
    });

    expect(callControl.hangupCall).toHaveBeenCalledWith(CALL_ID);
    expect(prisma.call.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ final_status: ROBOCALL_BLOCKED_STATUS }),
      }),
    );
    expect(prisma.screening.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ deepfake_result: 'fake', deepfake_score: 0.92 }),
      }),
    );
  });

  it('annotates the offer instead of hanging up on an inconsistent verdict (RF-4)', async () => {
    const { service, callControl, updates, prisma } = harness();

    await service.handleResult(CALL_ID, {
      result: 'fake',
      score: 0.95,
      consistency: 60,
      errorMessage: null,
    });

    expect(callControl.hangupCall).not.toHaveBeenCalled();
    expect(prisma.call.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ robocall_confidence: 0.95 }) }),
    );
    expect(updates.emitScreeningUpdate).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        callControlId: CALL_ID,
        deepfake: { result: 'fake', score: 0.95, consistency: 60 },
      }),
    );
  });

  it('records a human verdict without ending the call (RF-5)', async () => {
    const { service, callControl, updates } = harness();

    await service.handleResult(CALL_ID, {
      result: 'real',
      score: 0.05,
      consistency: 99,
      errorMessage: null,
    });

    expect(callControl.hangupCall).not.toHaveBeenCalled();
    expect(updates.emitScreeningUpdate).toHaveBeenCalled();
  });

  it('treats silence_timeout as phantom silence only when nothing was transcribed (RF-6, Spec 005 edge case)', async () => {
    const { service, prisma, callControl } = harness();

    await service.handleResult(CALL_ID, {
      result: 'silence_timeout',
      score: null,
      consistency: null,
      errorMessage: null,
    });

    expect(prisma.call.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ final_status: 'PHANTOM_SILENCE' }),
      }),
    );
    expect(callControl.hangupCall).toHaveBeenCalledWith(CALL_ID);
    // The timeout is recorded as the verdict, with no score to attribute to it.
    expect(prisma.screening.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          deepfake_result: 'silence_timeout',
          deepfake_score: null,
        }),
      }),
    );
  });

  it('does not end a call on silence_timeout when the session already has speech (Spec 005 edge case)', async () => {
    const { service, prisma, callControl, assistant } = harness();
    assistant.hasSpeech.mockReturnValue(true);

    await service.handleResult(CALL_ID, {
      result: 'silence_timeout',
      score: null,
      consistency: null,
      errorMessage: null,
    });

    expect(callControl.hangupCall).not.toHaveBeenCalled();
    expect(prisma.call.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ final_status: 'PHANTOM_SILENCE' }),
      }),
    );
    expect(prisma.screening.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ deepfake_result: 'silence_timeout' }),
      }),
    );
  });

  it('checks the persisted transcript when the session was already released (Spec 005 edge case)', async () => {
    const { service, prisma, callControl, assistant } = harness();
    assistant.hasSpeech.mockReturnValue(false);
    prisma.screening.findUnique.mockResolvedValue({ full_transcript: 'No es fácil.' });

    await service.handleResult(CALL_ID, {
      result: 'silence_timeout',
      score: null,
      consistency: null,
      errorMessage: null,
    });

    expect(callControl.hangupCall).not.toHaveBeenCalled();
  });

  it('fails safe when the transcript cannot be read: it does not cut the caller off', async () => {
    const { service, prisma, callControl, assistant } = harness();
    assistant.hasSpeech.mockReturnValue(false);
    prisma.screening.findUnique.mockRejectedValue(new Error('database closed'));

    await service.handleResult(CALL_ID, {
      result: 'silence_timeout',
      score: null,
      consistency: null,
      errorMessage: null,
    });

    expect(callControl.hangupCall).not.toHaveBeenCalled();
  });

  it('never ends a call on a detection error (RF-7)', async () => {
    const { service, callControl, prisma } = harness();

    await service.handleError(CALL_ID, 'detection_timeout');

    expect(callControl.hangupCall).not.toHaveBeenCalled();
    expect(prisma.call.update).not.toHaveBeenCalled();
  });

  it('leaves a terminal call untouched', async () => {
    const { service, prisma, callControl } = harness();
    prisma.call.findUnique.mockResolvedValue({
      call_id: CALL_ROW_ID,
      user_id: USER_ID,
      final_status: 'BLOCKED_PREFIX',
    });

    await service.handleResult(CALL_ID, {
      result: 'fake',
      score: 0.99,
      consistency: 99,
      errorMessage: null,
    });

    expect(callControl.hangupCall).not.toHaveBeenCalled();
  });
});
