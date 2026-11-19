import { Inject, Injectable, Logger } from '@nestjs/common';

import { suppressesVoicemailPush, transcriptExcerpt } from '@moshimoshi/shared';
import type { VoicemailPushPayload, VoicemailSummary } from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';
import { AvailabilityProfileService } from '../../filtering/services/availability-profile.service';
import { CallComfortAudioService } from './call-comfort-audio.service';
import { TERMINAL_CALL_STATUSES as TERMINAL_STATUSES } from './inbound-call.service';
import { TelnyxCallControlService } from './telnyx-call-control.service';

/** Spec 019 RF-7: the maximum message length. */
export const VOICEMAIL_MAX_DURATION_SECONDS = 120;

/**
 * Spec 019 RF-5: the spoken greeting, in Spanish, with the assistant's voice.
 *
 * It is a phrase rather than an asset so the mailbox explains itself out of the
 * box, and so changing the wording does not need a recording or a deploy of audio.
 */
export const VOICEMAIL_GREETING_TEXT =
  'Ahora no podemos atenderte. Deja tu mensaje después del tono.';

/**
 * Fallback when `call.speak.ended` never arrives: recording starts anyway, so a
 * lost webhook cannot cost the caller their message.
 */
export const GREETING_END_FALLBACK_MS = 8_000;

export interface VoicemailPushPort {
  dispatchVoicemail(userId: number, payload: VoicemailPushPayload): Promise<boolean>;
}

export const VOICEMAIL_PUSH_PORT = Symbol('VOICEMAIL_PUSH_PORT');

function appendTranscript(current: string, fragment: string): string {
  const transcript = current.trim();
  if (transcript.endsWith(fragment)) {
    return transcript;
  }
  return `${transcript} ${fragment}`.trim();
}

interface MailboxSession {
  userId: number;
  callId: number;
  transcript: string;
  recordingId: string | null;
  recordingUrl: string | null;
  durationSeconds: number;
  voicemailId: number | null;
  persistence: Promise<void>;
  startedAtMs: number;
  timer: NodeJS.Timeout | null;
  /** Spec 019 RF-5: recording waits for the spoken greeting to end. */
  greetingTimer: NodeJS.Timeout | null;
  recordingStarted: boolean;
  /** True only when the carrier accepted `record_start`; a refused one is no message. */
  recordingAccepted: boolean;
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
  private readonly transcribingCalls = new Set<string>();
  private readonly lateTranscriptWrites = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly callControl: TelnyxCallControlService,
    private readonly comfortAudio: CallComfortAudioService,
    @Inject(VOICEMAIL_PUSH_PORT) private readonly push: VoicemailPushPort,
    private readonly profiles: AvailabilityProfileService,
  ) {}

  get activeCount(): number {
    return this.sessions.size;
  }

  isActive(callControlId: string): boolean {
    return this.sessions.has(callControlId);
  }

  /** Records a transcription started by another stage of the same call. */
  setTranscriptionActive(callControlId: string, active: boolean): void {
    if (active) {
      this.transcribingCalls.add(callControlId);
    } else {
      this.transcribingCalls.delete(callControlId);
    }
  }

  async start(callControlId: string, userId: number, callId: number): Promise<void> {
    if (this.sessions.has(callControlId)) {
      return;
    }

    // The caller may already have told the assistant why they called. Carry that
    // transcript into the mailbox message so the user does not receive only the
    // confused seconds after the greeting.
    const screeningTranscript = await this.readScreeningTranscript(callId);

    const session: MailboxSession = {
      userId,
      callId,
      transcript: screeningTranscript,
      recordingId: null,
      recordingUrl: null,
      durationSeconds: 0,
      voicemailId: null,
      persistence: Promise.resolve(),
      startedAtMs: Date.now(),
      timer: null,
      greetingTimer: null,
      recordingStarted: false,
      recordingAccepted: false,
      finishing: false,
    };
    this.sessions.set(callControlId, session);

    await this.comfortAudio.stopRingback(callControlId);

    // Spec 019 RF-5: the greeting is spoken in Spanish, and recording starts when
    // it ends so the caller is never asked to speak into a playing prompt.
    session.greetingTimer = setTimeout(() => {
      void this.beginRecording(callControlId);
    }, GREETING_END_FALLBACK_MS);
    session.greetingTimer.unref?.();

    const spoken = await this.callControl.speak(callControlId, VOICEMAIL_GREETING_TEXT, {
      // Spec 021 (diagnostic): the greeting's token, so its `call.speak.ended`
      // cannot be mistaken for a screening prompt's.
      clientState: { k: 'greeting' },
    });
    if (!spoken) {
      // A rejected greeting must not cost the caller their message.
      this.logger.warn(
        `Mailbox greeting could not be spoken for ${callControlId}; recording starts now.`,
      );
      await this.beginRecording(callControlId);
    }
  }

  /** `call.speak.ended`: the greeting finished, so the mailbox starts recording. */
  async handleSpeakEnded(callControlId: string): Promise<boolean> {
    const session = this.sessions.get(callControlId);
    if (!session || session.finishing || session.recordingStarted) {
      return false;
    }
    await this.beginRecording(callControlId);
    return true;
  }

  private async beginRecording(callControlId: string): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session || session.finishing || session.recordingStarted) {
      return;
    }
    session.recordingStarted = true;
    if (session.greetingTimer) {
      clearTimeout(session.greetingTimer);
      session.greetingTimer = null;
    }
    session.startedAtMs = Date.now();

    const recording = await this.callControl.startRecording(callControlId);
    session.recordingAccepted = recording;
    if (!this.transcribingCalls.has(callControlId)) {
      const transcriptionStarted = await this.callControl.startTranscription(callControlId);
      this.setTranscriptionActive(callControlId, transcriptionStarted);
    }

    session.timer = setTimeout(() => {
      void this.finish(callControlId);
    }, VOICEMAIL_MAX_DURATION_SECONDS * 1000);
    session.timer.unref?.();
  }

  async handleTranscription(callControlId: string, text: string): Promise<void> {
    const session = this.sessions.get(callControlId);
    const fragment = text.trim();
    if (!session || fragment.length === 0) {
      return;
    }
    // A buffered fragment from the assistant stream can arrive after the mailbox
    // starts; do not append a sentence the seeded transcript already ends with.
    if (session.transcript.endsWith(fragment)) {
      return;
    }
    session.transcript = appendTranscript(session.transcript, fragment);
    this.queueSessionPersistence(session);
  }

  /**
   * Persists transcription webhooks that arrive after the mailbox session has
   * been finalized. Telnyx may deliver the final fragments after `call.hangup`.
   */
  async handleLateTranscription(callControlId: string, text: string): Promise<void> {
    const fragment = text.trim();
    if (fragment.length === 0) {
      return;
    }

    const previous = this.lateTranscriptWrites.get(callControlId) ?? Promise.resolve();
    const write = previous
      .catch(() => undefined)
      .then(async () => {
        const voicemail = await this.prisma.voicemail.findFirst({
          where: { call: { telnyx_call_control_id: callControlId } },
          select: { voicemail_id: true, transcript_text: true },
        });
        if (!voicemail) {
          return;
        }

        const transcript = appendTranscript(voicemail.transcript_text, fragment);
        if (transcript === voicemail.transcript_text.trim()) {
          return;
        }

        await this.prisma.voicemail.update({
          where: { voicemail_id: voicemail.voicemail_id },
          data: { transcript_text: transcript },
        });
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `Could not store a late voicemail transcript for ${callControlId}: ${(error as Error).message}`,
        );
      });

    this.lateTranscriptWrites.set(callControlId, write);
    try {
      await write;
    } finally {
      if (this.lateTranscriptWrites.get(callControlId) === write) {
        this.lateTranscriptWrites.delete(callControlId);
      }
    }
  }

  /**
   * Spec 018/019: the reason the caller gave the assistant before the handoff.
   * Best effort: a failed read leaves the mailbox transcript as the recorded part.
   */
  private async readScreeningTranscript(callId: number): Promise<string> {
    try {
      const screening = await this.prisma.screening.findUnique({
        where: { call_id: callId },
        select: { full_transcript: true },
      });
      return (screening?.full_transcript ?? '').trim();
    } catch (error) {
      this.logger.warn(
        `Could not read the screening transcript for call ${callId}: ${(error as Error).message}`,
      );
      return '';
    }
  }

  /** `call.recording.saved`: the provider has the file and its public URL. */
  async handleRecordingSaved(
    callControlId: string,
    recordingId: string | null,
    recordingUrl: string | null,
    durationSeconds: number,
  ): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (session) {
      if (recordingId !== null) {
        session.recordingId = recordingId;
      }
      if (recordingUrl !== null) {
        session.recordingUrl = recordingUrl;
      }
      if (durationSeconds > 0) {
        session.durationSeconds = durationSeconds;
      }
      this.queueSessionPersistence(session);
      return;
    }

    // The provider often emits `call.recording.saved` after `call.hangup`, and
    // `finish` has already stored the row and removed the session by then. Without
    // this path the row keeps recording_url = null and the device can never
    // download the audio.
    await this.storeLateRecording(
      callControlId,
      recordingId,
      recordingUrl,
      durationSeconds,
    );
  }

  private async storeLateRecording(
    callControlId: string,
    recordingId: string | null,
    recordingUrl: string | null,
    durationSeconds: number,
  ): Promise<void> {
    if (recordingId === null && recordingUrl === null) {
      return;
    }

    try {
      const call = await this.prisma.call.findUnique({
        where: { telnyx_call_control_id: callControlId },
        select: { call_id: true },
      });
      if (!call) {
        return;
      }

      const result = await this.prisma.voicemail.updateMany({
        where: { call_id: call.call_id },
        data: {
          ...(recordingId !== null ? { recording_id: recordingId } : {}),
          ...(recordingUrl !== null ? { recording_url: recordingUrl } : {}),
          ...(durationSeconds > 0 ? { duration_seconds: durationSeconds } : {}),
        },
      });
      if (result.count === 0) {
        this.logger.warn(
          `Late recording for call ${call.call_id} arrived without a voicemail row.`,
        );
        return;
      }
      this.logger.log(`Stored late recording reference for call ${call.call_id}.`);
    } catch (error) {
      this.logger.warn(
        `Could not store the late recording for ${callControlId}: ${(error as Error).message}`,
      );
    }
  }

  async handleHangup(callControlId: string): Promise<void> {
    try {
      await this.finish(callControlId);
    } finally {
      this.setTranscriptionActive(callControlId, false);
    }
  }

  private async finish(callControlId: string): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session || session.finishing) {
      return;
    }
    session.finishing = true;
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
    if (session.greetingTimer) {
      clearTimeout(session.greetingTimer);
      session.greetingTimer = null;
    }

    await this.callControl.stopRecording(callControlId).catch(() => undefined);
    await this.callControl.stopTranscription(callControlId).catch(() => undefined);
    this.setTranscriptionActive(callControlId, false);

    // Spec 019 RF-16: a mailbox that never recorded is not a message. When a
    // recording was attempted and the carrier refused it (observed: `speak` and
    // `record_start` both 422 on a leg that was already gone), a row plus a push
    // would announce audio that never existed. A caller who hung up during the
    // greeting is different: nothing was attempted, and the screening transcript
    // carried into the mailbox is still worth keeping.
    const hasAudio = session.recordingAccepted || session.recordingId !== null;
    if (session.recordingStarted && !hasAudio) {
      this.logger.warn(
        `Mailbox for ${callControlId} ended before any recording was accepted; no message stored.`,
      );
      this.sessions.delete(callControlId);
      await this.recordStoreFailure(session.callId);
      await this.callControl.hangupCall(callControlId).catch(() => undefined);
      return;
    }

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
          ...(session.recordingId !== null ? { recording_id: session.recordingId } : {}),
          ...(session.recordingUrl !== null ? { recording_url: session.recordingUrl } : {}),
        },
      });

      session.voicemailId = voicemail.voicemail_id;
      this.queueSessionPersistence(session);
      await this.flushSessionPersistence(session);
      await this.recordVerdict(session.callId);
      await this.notify(session.userId, voicemail.voicemail_id, session.transcript, duration);
    } catch (error) {
      this.logger.warn(
        `Voicemail store failed for call ${session.callId}: ${(error as Error).message}`,
      );
      // Spec 017 RF-11: a message that could not be stored must not leave the
      // caller connected to a mailbox that will never answer.
      await this.recordStoreFailure(session.callId);
    } finally {
      await this.flushSessionPersistence(session);
      this.sessions.delete(callControlId);
    }

    // Spec 019 RF-7: the mailbox ends at the caller's hangup or at the 120-second
    // cap. The cap stops the recording above, and this releases the leg; a
    // redelivered hangup is a no-op.
    await this.callControl.hangupCall(callControlId).catch(() => undefined);
  }

  private queueSessionPersistence(session: MailboxSession): void {
    if (session.voicemailId === null) {
      return;
    }

    const voicemailId = session.voicemailId;
    session.persistence = session.persistence
      .catch(() => undefined)
      .then(async () => {
        if (session.voicemailId !== voicemailId) {
          return;
        }
        await this.prisma.voicemail.update({
          where: { voicemail_id: voicemailId },
          data: {
            transcript_text: session.transcript,
            ...(session.recordingId !== null ? { recording_id: session.recordingId } : {}),
            ...(session.recordingUrl !== null ? { recording_url: session.recordingUrl } : {}),
            ...(session.durationSeconds > 0 ? { duration_seconds: session.durationSeconds } : {}),
          },
        });
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `Could not update voicemail ${voicemailId}: ${(error as Error).message}`,
        );
      });
  }

  private async flushSessionPersistence(session: MailboxSession): Promise<void> {
    while (true) {
      const pending = session.persistence;
      await pending;
      if (pending === session.persistence) {
        return;
      }
    }
  }

  /** Spec 017 RF-11: records the miss unless another stage already decided. */
  private async recordStoreFailure(callId: number): Promise<void> {
    try {
      await this.prisma.call.updateMany({
        where: {
          call_id: callId,
          final_status: { notIn: [...TERMINAL_STATUSES] },
        },
        data: { final_status: 'MISSED', ended_at: new Date() },
      });
    } catch (error) {
      this.logger.warn(
        `Could not record the mailbox failure for call ${callId}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Records the mailbox outcome on the call, unless another stage already wrote a
   * terminal verdict.
   *
   * It lives here because every mailbox entry point needs it — decline, timeout,
   * unreachable device, and a STRICT profile — and duplicating the "do not relabel a
   * terminal call" guard in each caller is how verdicts start drifting.
   */
  private async recordVerdict(callId: number): Promise<void> {
    try {
      const call = await this.prisma.call.findUnique({
        where: { call_id: callId },
        select: { final_status: true },
      });
      if (!call || TERMINAL_STATUSES.has(call.final_status)) {
        return;
      }
      await this.prisma.call.update({
        where: { call_id: callId },
        data: { final_status: 'FORWARDED_VOICEMAIL' },
      });
    } catch (error) {
      this.logger.debug(
        `Could not record the mailbox verdict for call ${callId}: ${(error as Error).message}`,
      );
    }
  }

  /** Spec 019 RF-20: the push is suppressed in BUSY and STRICT (Spec 022 RF-7). */
  private async notify(
    userId: number,
    voicemailId: number,
    transcript: string,
    _duration: number,
  ): Promise<void> {
    const profile = await this.profiles.getProfile(userId);
    if (suppressesVoicemailPush(profile)) {
      this.logger.log(
        `Voicemail ${voicemailId} stored without a push: the ${profile} profile suppresses it.`,
      );
      return;
    }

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
      readAt: row.read_at?.toISOString() ?? null,
    }));
  }

  /**
   * Spec 022 RF-7: opening a message marks it read.
   *
   * Idempotent: a second open leaves the original timestamp, so the inbox cannot
   * shuffle the order by re-reading. Returns null when the message is not the
   * owner's, which the controller turns into a 404.
   */
  async markRead(voicemailId: number, userId: number): Promise<boolean> {
    const row = await this.getForUser(voicemailId, userId);
    if (!row) {
      return false;
    }
    if (!row.read_at) {
      await this.prisma.voicemail.update({
        where: { voicemail_id: voicemailId },
        data: { read_at: new Date() },
      });
    }
    return true;
  }

  async getForUser(voicemailId: number, userId: number) {
    return this.prisma.voicemail.findFirst({
      where: { voicemail_id: voicemailId, call: { user_id: userId } },
    });
  }

  /**
   * Spec 019 RF-28: the audio link handed to the owner.
   *
   * The stored provider URL expires after about an hour, so a message downloaded
   * later would fail even though the recording still exists. When the
   * `recording_id` is known, ask the provider for a fresh link and cache it; the
   * stored URL remains the fallback if the refresh is unavailable.
   */
  async audioUrlFor(voicemailId: number, userId: number): Promise<string | null> {
    const row = await this.getForUser(voicemailId, userId);
    if (!row) {
      return null;
    }

    if (row.recording_id) {
      const fresh = await this.callControl.getRecordingUrl(row.recording_id);
      if (fresh) {
        try {
          await this.prisma.voicemail.update({
            where: { voicemail_id: voicemailId },
            data: { recording_url: fresh },
          });
        } catch (error) {
          // The fresh link is still returned; failing to cache it only means the
          // next request asks the provider again.
          this.logger.warn(
            `Could not cache the refreshed recording URL for ${voicemailId}: ${
              (error as Error).message
            }`,
          );
        }
        return fresh;
      }
    }

    return row.recording_url;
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
