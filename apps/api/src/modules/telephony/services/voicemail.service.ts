import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { transcriptExcerpt } from '@moshimoshi/shared';
import type { VoicemailPushPayload, VoicemailSummary } from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';
import { CallComfortAudioService } from './call-comfort-audio.service';
import { TelnyxCallControlService } from './telnyx-call-control.service';

/** Spec 019 RF-7: the maximum message length. */
export const VOICEMAIL_MAX_DURATION_SECONDS = 120;

/** Spec 019: default greeting tone when no dedicated asset is configured. */
export const VOICEMAIL_GREETING_ENV = 'VOICEMAIL_GREETING_URL';

export interface VoicemailPushPort {
  dispatchVoicemail(userId: number, payload: VoicemailPushPayload): Promise<boolean>;
}

export const VOICEMAIL_PUSH_PORT = Symbol('VOICEMAIL_PUSH_PORT');

interface MailboxSession {
  userId: number;
  callId: number;
  transcript: string;
  recordingId: string | null;
  recordingUrl: string | null;
  durationSeconds: number;
  startedAtMs: number;
  timer: NodeJS.Timeout | null;
  finishing: boolean;
}

/**
 * Spec 019: the smart mailbox.
 *
 * The carrier records and transcribes; this service owns the session, stores the
 * transcript with the call, exposes the recording to the owner's device and
 * deletes the cloud copy after the device confirms the download.
 */
@Injectable()
export class VoicemailService {
  private readonly logger = new Logger(VoicemailService.name);
  private readonly sessions = new Map<string, MailboxSession>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly callControl: TelnyxCallControlService,
    private readonly comfortAudio: CallComfortAudioService,
    @Inject(VOICEMAIL_PUSH_PORT) private readonly push: VoicemailPushPort,
    private readonly config: ConfigService,
  ) {}

  get activeCount(): number {
    return this.sessions.size;
  }

  isActive(callControlId: string): boolean {
    return this.sessions.has(callControlId);
  }

  async start(callControlId: string, userId: number, callId: number): Promise<void> {
    if (this.sessions.has(callControlId)) {
      return;
    }

    const session: MailboxSession = {
      userId,
      callId,
      transcript: '',
      recordingId: null,
      recordingUrl: null,
      durationSeconds: 0,
      startedAtMs: Date.now(),
      timer: null,
      finishing: false,
    };
    this.sessions.set(callControlId, session);

    await this.comfortAudio.stopRingback(callControlId);
    const greeting = this.config.get<string>(VOICEMAIL_GREETING_ENV);
    if (greeting) {
      await this.callControl.startPlayback(callControlId, { audioUrl: greeting, loop: 1 });
    } else {
      this.logger.warn(
        `${VOICEMAIL_GREETING_ENV} is not configured; the mailbox starts with silence.`,
      );
    }

    await this.callControl.startRecording(callControlId);
    await this.callControl.startTranscription(callControlId);

    session.timer = setTimeout(() => {
      void this.finish(callControlId);
    }, VOICEMAIL_MAX_DURATION_SECONDS * 1000);
    session.timer.unref?.();
  }

  async handleTranscription(callControlId: string, text: string): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session || text.trim().length === 0) {
      return;
    }
    session.transcript = `${session.transcript} ${text}`.trim();
  }

  /** `call.recording.saved`: the provider has the file and its public URL. */
  async handleRecordingSaved(
    callControlId: string,
    recordingId: string | null,
    recordingUrl: string | null,
    durationSeconds: number,
  ): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return;
    }
    session.recordingId = recordingId;
    session.recordingUrl = recordingUrl;
    if (durationSeconds > 0) {
      session.durationSeconds = durationSeconds;
    }
  }

  async handleHangup(callControlId: string): Promise<void> {
    await this.finish(callControlId);
  }

  private async finish(callControlId: string): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session || session.finishing) {
      return;
    }
    session.finishing = true;
    this.sessions.delete(callControlId);
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }

    await this.callControl.stopRecording(callControlId).catch(() => undefined);
    await this.callControl.stopTranscription(callControlId).catch(() => undefined);

    const duration =
      session.durationSeconds > 0
        ? session.durationSeconds
        : Math.max(0, Math.round((Date.now() - session.startedAtMs) / 1000));

    try {
      const voicemail = await this.prisma.voicemail.upsert({
        where: { call_id: session.callId },
        create: {
          call_id: session.callId,
          transcript_text: session.transcript,
          duration_seconds: duration,
          download_status: 'PENDING_DOWNLOAD',
          recording_id: session.recordingId,
          recording_url: session.recordingUrl,
        },
        update: {
          transcript_text: session.transcript,
          duration_seconds: duration,
          recording_id: session.recordingId,
          recording_url: session.recordingUrl,
        },
      });

      await this.notify(session.userId, voicemail.voicemail_id, voicemail.transcript_text, duration);
    } catch (error) {
      this.logger.warn(
        `Voicemail store failed for call ${session.callId}: ${(error as Error).message}`,
      );
    }
  }

  private async notify(
    userId: number,
    voicemailId: number,
    transcript: string,
    _duration: number,
  ): Promise<void> {
    const call = await this.prisma.voicemail.findUnique({
      where: { voicemail_id: voicemailId },
      select: { call: { select: { origin_number: true } } },
    });
    const payload: VoicemailPushPayload = {
      type: 'voicemail_ready',
      voicemailId,
      callerNumber: call?.call.origin_number ?? 'ANONYMOUS',
      excerpt: transcriptExcerpt(transcript),
    };
    try {
      await this.push.dispatchVoicemail(userId, payload);
    } catch (error) {
      this.logger.warn(`Voicemail push failed for ${voicemailId}: ${(error as Error).message}`);
    }
  }

  async listForUser(userId: number): Promise<VoicemailSummary[]> {
    const rows = await this.prisma.voicemail.findMany({
      where: { call: { user_id: userId } },
      orderBy: { recorded_at: 'desc' },
      include: { call: { select: { origin_number: true } } },
    });

    return rows.map((row) => ({
      voicemailId: row.voicemail_id,
      callId: row.call_id,
      callerNumber: row.call?.origin_number ?? 'ANONYMOUS',
      transcript: row.transcript_text,
      excerpt: transcriptExcerpt(row.transcript_text),
      durationSeconds: row.duration_seconds,
      recordedAt: row.recorded_at.toISOString(),
      status: row.download_status as VoicemailSummary['status'],
    }));
  }

  async getForUser(voicemailId: number, userId: number) {
    return this.prisma.voicemail.findFirst({
      where: { voicemail_id: voicemailId, call: { user_id: userId } },
    });
  }

  /** RF-10: the device confirmed the download, so the cloud copy can go. */
  async confirmDownload(voicemailId: number, userId: number): Promise<boolean> {
    const row = await this.getForUser(voicemailId, userId);
    if (!row) {
      return false;
    }

    if (row.recording_id) {
      await this.callControl.deleteRecording(row.recording_id);
    }

    await this.prisma.voicemail.update({
      where: { voicemail_id: voicemailId },
      data: {
        download_status: 'AVAILABLE',
        downloaded_at: new Date(),
        recording_url: null,
      },
    });
    return true;
  }

  async deleteForUser(voicemailId: number, userId: number): Promise<boolean> {
    const row = await this.getForUser(voicemailId, userId);
    if (!row) {
      return false;
    }
    if (row.recording_id) {
      await this.callControl.deleteRecording(row.recording_id);
    }
    await this.prisma.voicemail.delete({ where: { voicemail_id: voicemailId } });
    return true;
  }
}
