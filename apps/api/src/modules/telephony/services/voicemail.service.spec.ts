import type { ConfigService } from '@nestjs/config';

import { PrismaService } from '../../../prisma/prisma.service';
import type { CallComfortAudioService } from './call-comfort-audio.service';
import type { TelnyxCallControlService } from './telnyx-call-control.service';
import {
  VoicemailService,
  VOICEMAIL_MAX_DURATION_SECONDS,
  type VoicemailPushPort,
} from './voicemail.service';

const CALL_ID = 'v3:mailbox-1';
const USER_ID = 7;
const CALL_ROW_ID = 3;

function harness() {
  const rows: Array<Record<string, unknown>> = [];
  const prisma = {
    voicemail: {
      upsert: jest.fn(async (args: { create: Record<string, unknown> }) => {
        const row = {
          voicemail_id: 11,
          ...args.create,
        };
        rows.push(row);
        return row;
      }),
      findUnique: jest.fn(async () => ({ call: { origin_number: '+51999999999' } })),
      findFirst: jest.fn(async () => rows[0] ?? null),
      findMany: jest.fn(async () => rows),
      update: jest.fn(async (args: { data: Record<string, unknown> }) => {
        Object.assign(rows[0], args.data);
        return rows[0];
      }),
      delete: jest.fn(async () => rows[0]),
    },
    call: { findFirst: jest.fn(async () => ({ origin_number: '+51999999999' })) },
  };
  const callControl = {
    startRecording: jest.fn().mockResolvedValue(true),
    stopRecording: jest.fn().mockResolvedValue(true),
    startTranscription: jest.fn().mockResolvedValue(true),
    stopTranscription: jest.fn().mockResolvedValue(true),
    startPlayback: jest.fn().mockResolvedValue(true),
    deleteRecording: jest.fn().mockResolvedValue(true),
  };
  const comfortAudio = { stopRingback: jest.fn().mockResolvedValue(true) };
  const push = { dispatchVoicemail: jest.fn().mockResolvedValue(true) };
  const config = { get: jest.fn().mockReturnValue(undefined) };

  const service = new VoicemailService(
    prisma as unknown as PrismaService,
    callControl as unknown as TelnyxCallControlService,
    comfortAudio as unknown as CallComfortAudioService,
    push as unknown as VoicemailPushPort,
    config as unknown as ConfigService,
  );

  return { service, prisma, callControl, comfortAudio, push, config, rows };
}

describe('VoicemailService (Spec 019)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('starts recording and transcription for the mailbox', async () => {
    const { service, callControl } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);

    expect(callControl.startRecording).toHaveBeenCalledWith(CALL_ID);
    expect(callControl.startTranscription).toHaveBeenCalledWith(CALL_ID);
  });

  it('persists the transcript and duration on hangup', async () => {
    const { service, prisma, push } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await service.handleTranscription(CALL_ID, 'hola, llamo por el pedido');
    await service.handleHangup(CALL_ID);

    expect(prisma.voicemail.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          call_id: CALL_ROW_ID,
          transcript_text: expect.stringContaining('pedido'),
        }),
      }),
    );
    expect(push.dispatchVoicemail).toHaveBeenCalled();
  });

  it('ends the recording at the 120-second maximum', async () => {
    const { service, callControl } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await jest.advanceTimersByTimeAsync(VOICEMAIL_MAX_DURATION_SECONDS * 1000 + 10);

    expect(callControl.stopRecording).toHaveBeenCalledWith(CALL_ID);
  });

  it('deletes the cloud recording when the device confirms the download', async () => {
    const { service, prisma, callControl } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await service.handleRecordingSaved(CALL_ID, 'rec-1', 'https://recordings/rec-1.mp3', 12);
    await service.handleHangup(CALL_ID);

    await service.confirmDownload(11, USER_ID);

    expect(callControl.deleteRecording).toHaveBeenCalledWith('rec-1');
    expect(prisma.voicemail.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ download_status: 'AVAILABLE' }),
      }),
    );
  });

  it('keeps the cloud copy when the download has not been confirmed', async () => {
    const { service, callControl } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await service.handleRecordingSaved(CALL_ID, 'rec-1', 'https://recordings/rec-1.mp3', 12);
    await service.handleHangup(CALL_ID);

    expect(callControl.deleteRecording).not.toHaveBeenCalled();
  });
});
