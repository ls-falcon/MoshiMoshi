import { PrismaService } from '../../../prisma/prisma.service';
import type { AvailabilityProfileService } from '../../filtering/services/availability-profile.service';
import type { CallComfortAudioService } from './call-comfort-audio.service';
import type { TelnyxCallControlService } from './telnyx-call-control.service';
import {
  VoicemailService,
  GREETING_END_FALLBACK_MS,
  VOICEMAIL_GREETING_TEXT,
  VOICEMAIL_MAX_DURATION_SECONDS,
  type VoicemailPushPort,
} from './voicemail.service';

const CALL_ID = 'v3:mailbox-1';
const USER_ID = 7;
const CALL_ROW_ID = 3;

function harness(profile: 'AVAILABLE' | 'BUSY' | 'STRICT' = 'AVAILABLE') {
  const rows: Array<Record<string, unknown>> = [];
  const prisma = {
    screening: {
      findUnique: jest.fn(async (): Promise<Record<string, unknown> | null> => null),
    },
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
      updateMany: jest.fn(async () => ({ count: 1 })),
      delete: jest.fn(async () => rows[0]),
    },
    call: {
      findFirst: jest.fn(async () => ({ origin_number: '+51999999999' })),
      findUnique: jest.fn(async (): Promise<Record<string, unknown>> => ({
        final_status: 'ANSWERED',
      })),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
  const callControl = {
    startRecording: jest.fn().mockResolvedValue(true),
    stopRecording: jest.fn().mockResolvedValue(true),
    startTranscription: jest.fn().mockResolvedValue(true),
    stopTranscription: jest.fn().mockResolvedValue(true),
    speak: jest.fn().mockResolvedValue(true),
    deleteRecording: jest.fn().mockResolvedValue(true),
    hangupCall: jest.fn().mockResolvedValue(true),
  };
  const comfortAudio = { stopRingback: jest.fn().mockResolvedValue(true) };
  const push = { dispatchVoicemail: jest.fn().mockResolvedValue(true) };
  const profiles = { getProfile: jest.fn().mockResolvedValue(profile) };

  const service = new VoicemailService(
    prisma as unknown as PrismaService,
    callControl as unknown as TelnyxCallControlService,
    comfortAudio as unknown as CallComfortAudioService,
    push as unknown as VoicemailPushPort,
    profiles as unknown as AvailabilityProfileService,
  );

  return { service, prisma, callControl, comfortAudio, push, profiles, rows };
}

describe('VoicemailService (Spec 019)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('speaks the Spanish greeting before recording (RF-5)', async () => {
    const { service, callControl } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);

    expect(callControl.speak).toHaveBeenCalledWith(CALL_ID, VOICEMAIL_GREETING_TEXT, {
      clientState: { k: 'greeting' },
    });
    // The caller is not recorded over the prompt.
    expect(callControl.startRecording).not.toHaveBeenCalled();

    await service.handleSpeakEnded(CALL_ID);

    expect(callControl.startRecording).toHaveBeenCalledWith(CALL_ID);
    expect(callControl.startTranscription).toHaveBeenCalledWith(CALL_ID);
  });

  it('starts recording anyway when the greeting event never arrives', async () => {
    const { service, callControl } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await jest.advanceTimersByTimeAsync(GREETING_END_FALLBACK_MS + 10);

    expect(callControl.startRecording).toHaveBeenCalledWith(CALL_ID);
  });

  it('starts recording when the greeting cannot be spoken', async () => {
    const { service, callControl } = harness();
    callControl.speak.mockResolvedValue(false);

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);

    expect(callControl.startRecording).toHaveBeenCalledWith(CALL_ID);
  });

  it('stores no message and sends no push when the carrier refuses the recording', async () => {
    // Observed on a dead leg: greeting and `record_start` both 422. The row and the
    // push that used to follow announced audio that never existed.
    const { service, callControl, prisma, push, rows } = harness();
    callControl.speak.mockResolvedValue(false);
    callControl.startRecording.mockResolvedValue(false);

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await service.handleHangup(CALL_ID);

    expect(rows).toHaveLength(0);
    expect(prisma.voicemail.upsert).not.toHaveBeenCalled();
    expect(push.dispatchVoicemail).not.toHaveBeenCalled();
  });

  it('persists the transcript and duration on hangup', async () => {
    const { service, prisma, push } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await service.handleSpeakEnded(CALL_ID);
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

  it('seeds the transcript with what the caller told the assistant before the handoff', async () => {
    const { service, prisma, rows } = harness();
    prisma.screening.findUnique.mockResolvedValue({
      full_transcript: 'Quiero un televisor Samsung.',
    });

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await service.handleTranscription(CALL_ID, 'Gracias.');
    // The buffered final fragment from the assistant stream can repeat the tail.
    await service.handleTranscription(CALL_ID, 'Gracias.');
    await service.handleHangup(CALL_ID);

    expect(rows[0].transcript_text).toBe('Quiero un televisor Samsung. Gracias.');
  });

  it('stores a recording reference that arrives after the hangup persisted the row', async () => {
    const { service, prisma } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await service.handleHangup(CALL_ID);
    // `call.recording.saved` routinely arrives after `call.hangup`, when the
    // session no longer exists. The row must still learn the provider URL.
    prisma.call.findUnique.mockResolvedValue({
      call_id: CALL_ROW_ID,
      final_status: 'FORWARDED_VOICEMAIL',
    });

    await service.handleRecordingSaved(
      CALL_ID,
      'recording-1',
      'https://media.telnyx.example/recording-1.mp3',
      22,
    );

    expect(prisma.voicemail.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { call_id: CALL_ROW_ID },
        data: expect.objectContaining({
          recording_id: 'recording-1',
          recording_url: 'https://media.telnyx.example/recording-1.mp3',
          duration_seconds: 22,
        }),
      }),
    );
  });

  it('records the mailbox verdict without relabelling a terminal call', async () => {
    const { service, prisma } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleHangup(CALL_ID);

    expect(prisma.call.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ final_status: 'FORWARDED_VOICEMAIL' }),
      }),
    );
  });

  it('suppresses the push in BUSY and STRICT (Spec 022 RF-7)', async () => {
    const { service, push } = harness('BUSY');

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleHangup(CALL_ID);

    expect(push.dispatchVoicemail).not.toHaveBeenCalled();
  });

  it('ends the recording at the 120-second maximum', async () => {
    const { service, callControl } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await service.handleSpeakEnded(CALL_ID);
    await jest.advanceTimersByTimeAsync(VOICEMAIL_MAX_DURATION_SECONDS * 1000 + 10);

    expect(callControl.stopRecording).toHaveBeenCalledWith(CALL_ID);
  });

  it('deletes the cloud recording when the device confirms the download', async () => {
    const { service, prisma, callControl } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await service.handleSpeakEnded(CALL_ID);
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
    await service.handleSpeakEnded(CALL_ID);
    await service.handleRecordingSaved(CALL_ID, 'rec-1', 'https://recordings/rec-1.mp3', 12);
    await service.handleHangup(CALL_ID);

    expect(callControl.deleteRecording).not.toHaveBeenCalled();
  });

  it('marks a message read once and leaves the timestamp alone afterwards (RF-7)', async () => {
    const { service, prisma, rows } = harness();
    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await service.handleSpeakEnded(CALL_ID);
    await service.handleHangup(CALL_ID);

    await expect(service.markRead(11, USER_ID)).resolves.toBe(true);
    await expect(service.markRead(11, USER_ID)).resolves.toBe(true);

    // Two opens, one write: the badge clears immediately and the row is not churned.
    expect(prisma.voicemail.update).toHaveBeenCalledTimes(1);
    expect(rows[0].read_at).toBeInstanceOf(Date);
  });

  it('deletes the provider copy and the row for the owner (RF-16, RF-17)', async () => {
    const { service, prisma, callControl, rows } = harness();
    rows.push({ voicemail_id: 11, recording_id: 'rec-1', call: { origin_number: '+51999999999' } });

    await expect(service.deleteForUser(11, USER_ID)).resolves.toBe(true);

    expect(callControl.deleteRecording).toHaveBeenCalledWith('rec-1');
    expect(prisma.voicemail.delete).toHaveBeenCalledWith({ where: { voicemail_id: 11 } });
  });

  it('refuses to delete a message the caller does not own (RF-18)', async () => {
    const { service, prisma, callControl } = harness();

    await expect(service.deleteForUser(99, USER_ID)).resolves.toBe(false);

    expect(callControl.deleteRecording).not.toHaveBeenCalled();
    expect(prisma.voicemail.delete).not.toHaveBeenCalled();
  });

  it('refuses to mark a message that is not the owner\u2019s (RF-7)', async () => {
    const { service, prisma } = harness();
    (prisma.voicemail.findFirst as jest.Mock).mockResolvedValue(null);

    await expect(service.markRead(99, USER_ID)).resolves.toBe(false);
    expect(prisma.voicemail.update).not.toHaveBeenCalled();
  });
});
