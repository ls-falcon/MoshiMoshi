import { NotFoundException } from '@nestjs/common';

import { VoicemailController } from './voicemail.controller';

const USER_ID = 7;

function harness(row: Record<string, unknown> | null = null) {
  const voicemails = {
    listForUser: jest.fn().mockResolvedValue([]),
    getForUser: jest.fn().mockResolvedValue(row),
    audioUrlFor: jest
      .fn()
      .mockResolvedValue(row ? (row.recording_url as string | null) : null),
    confirmDownload: jest.fn().mockResolvedValue(row !== null),
    deleteForUser: jest.fn().mockResolvedValue(row !== null),
    markRead: jest.fn().mockResolvedValue(row !== null),
  };
  const controller = new VoicemailController(voicemails as never);
  const request = { user: { user_id: USER_ID } } as never;

  return { controller, voicemails, request };
}

const ROW = {
  voicemail_id: 11,
  call_id: 3,
  recording_url: 'https://recordings.test/rec-1.mp3',
};

describe('VoicemailController (Spec 019)', () => {
  it('scopes every read to the verified token subject, never a path id', async () => {
    const { controller, voicemails, request } = harness(ROW);

    await controller.list(request);
    await controller.audio(11, request);
    await controller.downloaded(11, request);
    await controller.remove(11, request);

    expect(voicemails.listForUser).toHaveBeenCalledWith(USER_ID);
    expect(voicemails.audioUrlFor).toHaveBeenCalledWith(11, USER_ID);
    expect(voicemails.confirmDownload).toHaveBeenCalledWith(11, USER_ID);
    expect(voicemails.deleteForUser).toHaveBeenCalledWith(11, USER_ID);
  });

  it('returns the recording URL only to the owner (RF-9)', async () => {
    const { controller, voicemails, request } = harness(ROW);

    const response = await controller.audio(11, request);

    expect(voicemails.audioUrlFor).toHaveBeenCalledWith(11, USER_ID);
    expect(response.data).toEqual({ url: ROW.recording_url });
  });

  it('answers 404 for a message the caller does not own (RF-13)', async () => {
    const { controller, request } = harness(null);

    await expect(controller.audio(11, request)).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.downloaded(11, request)).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.remove(11, request)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers 404 once the cloud copy is gone, instead of handing out silence', async () => {
    const { controller, request } = harness({ ...ROW, recording_url: null });

    await expect(controller.audio(11, request)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('marks a message read for its owner only (RF-7)', async () => {
    const { controller, voicemails, request } = harness(ROW);

    await controller.read(11, request);

    expect(voicemails.markRead).toHaveBeenCalledWith(11, USER_ID);
  });

  it('answers 404 when marking another account message read (RF-7)', async () => {
    const { controller, request } = harness(null);

    await expect(controller.read(11, request)).rejects.toBeInstanceOf(NotFoundException);
  });
});
