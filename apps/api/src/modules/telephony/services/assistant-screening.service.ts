import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  ASSISTANT_NAME_GREETING,
  ASSISTANT_REASON_GREETING,
  SCREENING_TRANSCRIPT_TYPE,
} from '@moshimoshi/shared';
import type {
  AvailabilityProfile,
  NameMatchResult,
  ScreeningTranscriptFragment,
  ScreeningUpdatePayload,
} from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';
import { AvailabilityProfileService } from '../../filtering/services/availability-profile.service';
import { AnswerOfferService } from './answer-offer.service';
import { TelnyxCallControlService } from './telnyx-call-control.service';
import { VoicemailService } from './voicemail.service';

/** Spec 018: the name/reason answer closes after this much silence. */
export const SILENCE_WINDOW_MS = 5_000;

/** Spec 018: no speech at all after a greeting drops the call. */
export const PHANTOM_SILENCE_MS = 10_000;

/** Spec 018: terminal status for a caller who never spoke to the assistant. */
export const PHANTOM_SILENCE_STATUS = 'PHANTOM_SILENCE';

/** Fallback when `call.speak.ended` is late or missing (observed in the wild). */
export const SPEAK_END_FALLBACK_MS = 4_000;

/**
 * Spec 022 RF-4: how long a BUSY caller is given to state their reason before the
 * mailbox takes over. The assistant has already asked; this is the answer window.
 */
export const BUSY_REASON_WINDOW_MS = 10_000;

export interface ScreeningUpdatePort {
  emitScreeningUpdate(userId: number, payload: ScreeningUpdatePayload): Promise<boolean>;
}

export const SCREENING_UPDATE_PORT = Symbol('SCREENING_UPDATE_PORT');

type Phase = 'awaiting_name_speech' | 'name' | 'awaiting_reason_speech' | 'reason';

interface ScreeningSession {
  userId: number;
  callId: number;
  profileName: string;
  /** Spec 022 RF-11: snapshotted when the call starts, never re-read mid-call. */
  profileStatus: AvailabilityProfile;
  phase: Phase;
  nameText: string;
  reasonText: string;
  nameMatch: NameMatchResult;
  fragments: ScreeningTranscriptFragment[];
  sequence: number;
  silenceTimer: NodeJS.Timeout | null;
  phantomTimer: NodeJS.Timeout | null;
  /** Spec 005 RF-2: the 5 s window after a prompt ends. */
  answerTimer: NodeJS.Timeout | null;
  speakEndFallback: NodeJS.Timeout | null;
  persistTimer: NodeJS.Timeout | null;
  /** Spec 022 RF-4: the offer was withheld by BUSY, so the mailbox takes over. */
  busyMailbox: boolean;
  busyTimer: NodeJS.Timeout | null;
  promptText: string;
  /** Spec 005 RF-9: STT could not start, so windows must not hang up. */
  transcriptionFailed: boolean;
  /** Spec 005 RF-5, 009 RF-12: an offer exists, so abandonment is its verdict. */
  offered: boolean;
}

/** Lowercase, strip accents and punctuation, collapse whitespace. */
export function normalizeSpokenName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Spec 018 RF-3, RF-4: advisory comparison of the spoken name against the
 * recipient's profile name. A partial match (both tokens present) counts as a
 * match; an empty transcript is `UNKNOWN`, never a silent rejection.
 */
export function compareNames(spoken: string, profileName: string): NameMatchResult {
  const heard = normalizeSpokenName(spoken);
  const expected = normalizeSpokenName(profileName);
  if (heard.length === 0 || expected.length === 0) {
    return 'UNKNOWN';
  }
  if (heard === expected) {
    return 'MATCH';
  }
  const expectedTokens = expected.split(' ').filter((token) => token.length > 0);
  const heardTokens = new Set(heard.split(' '));
  return expectedTokens.every((token) => heardTokens.has(token)) ? 'MATCH' : 'MISMATCH';
}

/**
 * Spec 018 Tasks 2-4: the assistant screening sequence.
 *
 * The greeting is Telnyx `speak`; the transcript is Telnyx `call.transcription`.
 * The session is in memory because it lives for one call, like the offer
 * registry. The user is notified after the name comparison, always, and the
 * reason transcript is forwarded to the decision screen.
 */
@Injectable()
export class AssistantScreeningService {
  private readonly logger = new Logger(AssistantScreeningService.name);
  private readonly sessions = new Map<string, ScreeningSession>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly callControl: TelnyxCallControlService,
    private readonly answerOffer: AnswerOfferService,
    @Inject(SCREENING_UPDATE_PORT) private readonly updates: ScreeningUpdatePort,
    private readonly profiles: AvailabilityProfileService,
    private readonly voicemail: VoicemailService,
    private readonly config: ConfigService,
  ) {}

  async start(callControlId: string, userId: number, callId: number): Promise<void> {
    if (this.sessions.has(callControlId)) {
      return;
    }

    const profileName = await this.profileNameFor(userId);
    // Spec 022 RF-11: the profile is a property of the call once it starts. A
    // change made while the assistant is talking must not change this call's
    // outcome, so it is read once here and never again.
    const profileStatus = await this.profiles.getProfile(userId);
    const session: ScreeningSession = {
      userId,
      callId,
      profileName,
      profileStatus,
      phase: 'awaiting_name_speech',
      nameText: '',
      reasonText: '',
      nameMatch: 'UNKNOWN',
      fragments: [],
      sequence: 0,
      silenceTimer: null,
      phantomTimer: null,
      answerTimer: null,
      speakEndFallback: null,
      persistTimer: null,
      busyMailbox: false,
      busyTimer: null,
      promptText: '',
      transcriptionFailed: false,
      offered: false,
    };
    this.sessions.set(callControlId, session);

    const transcriptionStarted = await this.callControl.startTranscription(callControlId);
    this.logger.log(`Assistant screening started for ${callControlId} (user ${userId}).`);
    if (!transcriptionStarted) {
      // Spec 005 RF-9: never hang up because the transcriber is unavailable.
      // The session falls through to the offer (or the BUSY mailbox) instead.
      session.transcriptionFailed = true;
      this.logger.error(
        `transcription_start was refused for ${callControlId}; screening will not wait for speech.`,
      );
    }
    const spoken = await this.callControl.speak(callControlId, ASSISTANT_NAME_GREETING);
    if (!spoken) {
      this.logger.warn(`Name greeting could not be spoken for ${callControlId}.`);
      // No prompt means no answer to wait for; offer the call with UNKNOWN.
      await this.finalizeName(callControlId, session);
      return;
    }
    session.promptText = ASSISTANT_NAME_GREETING;
    if (session.transcriptionFailed) {
      // Nothing will ever be transcribed, so the answer window is pointless.
      // Finalize as soon as the greeting ends (or by the fallback).
      this.armSpeakEndFallback(callControlId, session);
    } else {
      this.armAnswerWindow(callControlId, session);
      this.armSpeakEndFallback(callControlId, session);
    }
  }

  /** `call.speak.ended`: the prompt finished, so the answer window can open. */
  async handleSpeakEnded(callControlId: string): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return;
    }

    this.clearSpeakEndFallback(session);
    this.logger.log(`Speak ended for ${callControlId}; opening the ${session.phase} window.`);
    if (session.phase === 'name' || session.phase === 'reason') {
      // The fallback already opened the window; its timer owns the budget.
      return;
    }
    await this.openAnswerWindow(callControlId, session);
  }

  private async openAnswerWindow(
    callControlId: string,
    session: ScreeningSession,
  ): Promise<void> {
    if (session.phase === 'awaiting_name_speech') {
      session.phase = 'name';
      if (session.transcriptionFailed) {
        // Spec 005 RF-9: no STT means no answer to wait for. The name is
        // UNKNOWN and the call falls through instead of being dropped.
        await this.finalizeName(callControlId, session);
        return;
      }
      this.armAnswerWindow(callControlId, session);
      return;
    }

    if (session.phase === 'awaiting_reason_speech') {
      session.phase = 'reason';
      // Spec 009 RF-8: the original window was partly spent on the reason prompt.
      // Restart it so the user still gets the full decision time, and tell the
      // device about the new instant.
      const deadline = this.answerOffer.extendOffer(callControlId);
      if (deadline) {
        await this.broadcast(callControlId, session, deadline.getTime());
      }
      // BUSY withholds the offer, so the mailbox needs a window after the reason
      // prompt. Every other profile already has an offer on the screen and the
      // offer deadline owns the wait; arming silence here would hang up a call
      // the user can still answer (Spec 005 RF-5).
      if (session.busyMailbox) {
        this.armBusyMailbox(callControlId, session);
      }
    }
  }

  /**
   * Spec 005 RF-2: five seconds after the prompt, no fragment means the caller
   * never started; the ten-second phantom window then runs before the drop.
   */
  private armAnswerWindow(callControlId: string, session: ScreeningSession): void {
    this.clearAnswerTimer(session);
    session.answerTimer = setTimeout(() => {
      session.answerTimer = null;
      const spoke =
        session.phase === 'name' ? session.nameText.length > 0 : session.reasonText.length > 0;
      if (!spoke) {
        this.armPhantom(callControlId, session);
      }
    }, this.silenceWindowMs());
    session.answerTimer.unref?.();
  }

  private clearAnswerTimer(session: ScreeningSession): void {
    if (session.answerTimer) {
      clearTimeout(session.answerTimer);
      session.answerTimer = null;
    }
  }

  private armSpeakEndFallback(callControlId: string, session: ScreeningSession): void {
    this.clearSpeakEndFallback(session);
    session.speakEndFallback = setTimeout(() => {
      session.speakEndFallback = null;
      this.logger.warn(
        `No call.speak.ended for ${callControlId}; opening the ${session.phase} window by fallback.`,
      );
      void this.openAnswerWindow(callControlId, session);
    }, SPEAK_END_FALLBACK_MS);
    session.speakEndFallback.unref?.();
  }

  private clearSpeakEndFallback(session: ScreeningSession): void {
    if (session.speakEndFallback) {
      clearTimeout(session.speakEndFallback);
      session.speakEndFallback = null;
    }
  }

  /** `call.transcription`: append, broadcast, and reset the silence window. */
  async handleTranscription(
    callControlId: string,
    text: string,
    isFinal: boolean,
  ): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session || text.trim().length === 0) {
      return;
    }
    if (session.phase !== 'name' && session.phase !== 'reason') {
      this.logger.warn(
        `Transcription for ${callControlId} dropped: phase ${session.phase} has no open window.`,
      );
      return;
    }

    // The carrier transcribes the call, not a chosen leg, and the webhook carries
    // no speaker label. A final segment buffered while the assistant was speaking
    // can therefore arrive after `call.speak.ended` and look like the caller. Drop
    // it when the whole fragment is a piece of the prompt we just spoke; a real
    // answer that merely contains the word ("Gracias, llamo por...") is kept.
    const spoken = normalizeSpokenName(text);
    const prompt = normalizeSpokenName(session.promptText);
    if (spoken.length > 0 && prompt.includes(spoken)) {
      this.logger.debug(
        `Dropped assistant echo for ${callControlId}: "${text.trim()}"`,
      );
      return;
    }

    this.logger.log(
      `Transcription for ${callControlId} (phase ${session.phase}): ${text}`,
    );

    const firstReasonFragment =
      session.phase === 'reason' && session.reasonText.length === 0;
    if (session.phase === 'name') {
      session.nameText = `${session.nameText} ${text}`.trim();
    } else {
      session.reasonText = `${session.reasonText} ${text}`.trim();
    }

    const fragment: ScreeningTranscriptFragment = { text: text.trim(), sequence: session.sequence++ };
    session.fragments.push(fragment);
    // Spec 009 RF-8: the caller has started giving the reason, so restart the
    // decision window from here. Without this the user is deciding against the
    // seconds already spent listening to the assistant.
    const deadline = firstReasonFragment ? this.answerOffer.extendOffer(callControlId) : null;
    await this.broadcast(callControlId, session, deadline?.getTime());
    this.schedulePersist(session);

    this.clearAnswerTimer(session);
    this.clearSilence(session);
    session.silenceTimer = setTimeout(() => {
      void this.onSilence(callControlId);
    }, this.silenceWindowMs());
    session.silenceTimer.unref?.();

    if (isFinal && session.phase === 'reason') {
      // A final reason fragment still waits for the silence window so a pause
      // mid-sentence is not mistaken for the end of the answer.
    }
  }

  /** Caller hung up or the user took over: persist and release the session. */
  async handleHangup(callControlId: string): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return;
    }
    // Spec 005 RF-6: a caller who drops before the offer exists abandoned the
    // screening, which is a different event from a call that completed. Once an
    // offer exists, Spec 009 RF-12 owns the verdict (CALLER_HANGUP).
    if (!session.offered) {
      await this.recordCallerAbandoned(session.callId);
    }
    await this.flushPersist(session);
    this.clearTimers(session);
    this.sessions.delete(callControlId);
  }

  private async onSilence(callControlId: string): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return;
    }
    session.silenceTimer = null;

    if (session.phase === 'name') {
      await this.finalizeName(callControlId, session);
    }
  }

  private async finalizeName(
    callControlId: string,
    session: ScreeningSession,
  ): Promise<void> {
    if (session.phase === 'awaiting_reason_speech' || session.phase === 'reason') {
      return;
    }

    this.clearTimers(session);
    session.nameMatch = compareNames(session.nameText, session.profileName);
    session.phase = 'awaiting_reason_speech';
    this.logger.log(
      `Name comparison for ${callControlId}: "${session.nameText}" vs "${session.profileName}" -> ${session.nameMatch}`,
    );
    await this.flushPersist(session);

    // Spec 018 decision B: notify the user on MATCH, MISMATCH and UNKNOWN.
    // Spec 022 RF-3, RF-4: BUSY only offers a match; everything else still gets
    // the reason question and then goes to the mailbox.
    const shouldOffer = session.profileStatus !== 'BUSY' || session.nameMatch === 'MATCH';
    if (shouldOffer) {
      session.offered = true;
      await this.answerOffer.beginScreening({
        callControlId,
        userId: session.userId,
        reason: 'assistant_completed',
        nameMatch: session.nameMatch,
      });
    } else {
      session.busyMailbox = true;
      this.logger.log(
        `BUSY profile: ${callControlId} has no name match (${session.nameMatch}); the offer is withheld.`,
      );
    }
    await this.broadcast(callControlId, session);

    const spoken = await this.callControl.speak(callControlId, ASSISTANT_REASON_GREETING);
    if (!spoken) {
      // Without the reason prompt there is nothing to wait for: BUSY goes to the
      // mailbox now, and every other profile already has its offer on screen.
      if (session.busyMailbox) {
        await this.handBusyCallToMailbox(callControlId, session);
      }
      return;
    }
    session.promptText = `${session.promptText} ${ASSISTANT_REASON_GREETING}`.trim();
    // No phantom after an offer (Spec 005 RF-5): the caller may be silent while
    // the user decides, and the offer deadline is what bounds that wait. A BUSY
    // call arms its mailbox window when the prompt ends (handleSpeakEnded).
    this.armSpeakEndFallback(callControlId, session);
  }

  /**
   * Spec 022 RF-4: the caller answered the reason question, so the mailbox takes
   * over. The window is the time given to speak; the assistant releases the call
   * first so the mailbox owns the transcript from that point.
   */
  private armBusyMailbox(callControlId: string, session: ScreeningSession): void {
    if (session.busyTimer) {
      clearTimeout(session.busyTimer);
    }
    session.busyTimer = setTimeout(() => {
      session.busyTimer = null;
      void this.handBusyCallToMailbox(callControlId, session);
    }, BUSY_REASON_WINDOW_MS);
    session.busyTimer.unref?.();
  }

  private async handBusyCallToMailbox(
    callControlId: string,
    session: ScreeningSession,
  ): Promise<void> {
    if (this.sessions.get(callControlId) !== session) {
      return;
    }
    this.clearTimers(session);
    this.sessions.delete(callControlId);
    try {
      await this.voicemail.start(callControlId, session.userId, session.callId);
    } catch (error) {
      this.logger.warn(
        `BUSY mailbox handoff failed for ${callControlId}: ${(error as Error).message}`,
      );
    }
  }

  /** Spec 021 RF-6: repeat the question the user's phrase interrupted. */
  async resumePrompt(callControlId: string): Promise<boolean> {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return false;
    }

    const prompt =
      session.phase === 'reason' || session.phase === 'awaiting_reason_speech'
        ? ASSISTANT_REASON_GREETING
        : ASSISTANT_NAME_GREETING;
    const spoken = await this.callControl.speak(callControlId, prompt);
    if (spoken) {
      session.promptText = `${session.promptText} ${prompt}`.trim();
      this.armSpeakEndFallback(callControlId, session);
    }
    return spoken;
  }

  /** Spec 021 RF-10: true while this call has a live assistant session. */
  hasSession(callControlId: string): boolean {
    return this.sessions.has(callControlId);
  }

  /**
   * Spec 005 RF-4: whether this call has produced any speech yet. Used by the
   * deepfake handler so a vendor `silence_timeout` cannot cut off a caller whose
   * words we already transcribed.
   */
  hasSpeech(callControlId: string): boolean {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return false;
    }
    return (
      session.nameText.trim().length > 0 ||
      session.reasonText.trim().length > 0 ||
      session.fragments.length > 0
    );
  }

  /**
   * Releases the assistant without writing a verdict. Used when another stage
   * takes the call over (the mailbox, or the user answering), so its timers stop
   * without the call being labelled abandoned.
   */
  async release(callControlId: string): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return;
    }
    await this.flushPersist(session);
    this.clearTimers(session);
    this.sessions.delete(callControlId);
  }

  private async broadcast(
    callControlId: string,
    session: ScreeningSession,
    deadlineAtMs?: number,
  ): Promise<void> {
    const payload: ScreeningUpdatePayload = {
      type: SCREENING_TRANSCRIPT_TYPE,
      callControlId,
      nameMatch: session.nameMatch,
      fragments: [...session.fragments],
      ...(deadlineAtMs !== undefined ? { deadlineAtMs } : {}),
    };
    try {
      await this.updates.emitScreeningUpdate(session.userId, payload);
    } catch (error) {
      this.logger.debug(
        `Screening update could not be delivered for ${callControlId}: ${(error as Error).message}`,
      );
    }
  }

  private schedulePersist(session: ScreeningSession): void {
    if (session.persistTimer) {
      clearTimeout(session.persistTimer);
    }
    session.persistTimer = setTimeout(() => {
      session.persistTimer = null;
      void this.persistScreening(session);
    }, 500);
    session.persistTimer.unref?.();
  }

  private async flushPersist(session: ScreeningSession): Promise<void> {
    if (session.persistTimer) {
      clearTimeout(session.persistTimer);
      session.persistTimer = null;
    }
    await this.persistScreening(session);
  }

  /** Spec 018 RF-18: the prompt, the name result and the transcript live with the call. */
  private async persistScreening(session: ScreeningSession): Promise<void> {
    const fullTranscript = [session.nameText, session.reasonText]
      .filter((part) => part.length > 0)
      .join(' ')
      .trim();

    try {
      await this.prisma.screening.upsert({
        where: { call_id: session.callId },
        create: {
          call_id: session.callId,
          tts_user_response: session.promptText,
          full_transcript: fullTranscript,
          name_match: session.nameMatch,
        },
        update: {
          tts_user_response: session.promptText,
          full_transcript: fullTranscript,
          name_match: session.nameMatch,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Could not persist screening for call ${session.callId}: ${(error as Error).message}`,
      );
    }
  }

  private armPhantom(callControlId: string, session: ScreeningSession): void {
    if (session.phantomTimer) {
      clearTimeout(session.phantomTimer);
    }
    session.phantomTimer = setTimeout(() => {
      void this.onPhantomSilence(callControlId);
    }, this.phantomSilenceMs());
    session.phantomTimer.unref?.();
  }

  private async onPhantomSilence(callControlId: string): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return;
    }
    session.phantomTimer = null;

    const spokeInPhase =
      session.phase === 'name'
        ? session.nameText.length > 0
        : session.reasonText.length > 0;
    if (spokeInPhase) {
      return;
    }

    this.logger.log(`Phantom silence on ${callControlId}; dropping the screening call.`);
    await this.flushPersist(session);
    this.clearTimers(session);
    this.sessions.delete(callControlId);
    await this.recordPhantomSilence(session.callId);
    await this.callControl.stopTranscription(callControlId).catch(() => undefined);
    await this.callControl.hangupCall(callControlId);
  }

  /**
   * Writes the terminal status before hanging up so the generic hangup handler
   * cannot rewrite the call as COMPLETED (Spec 018). Only a non-terminal row is
   * touched, so a verdict written by another stage wins.
   */
  private async recordPhantomSilence(callId: number): Promise<void> {
    try {
      await this.prisma.call.updateMany({
        where: {
          call_id: callId,
          final_status: { in: ['RINGING', 'FORWARDED_SCREENING'] },
        },
        data: {
          final_status: PHANTOM_SILENCE_STATUS,
          ended_at: new Date(),
          duration_seconds: 0,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Could not record phantom silence for call ${callId}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Spec 005 RF-6: the caller hung up before the assistant finished. Written
   * before the generic hangup handler runs, which then leaves the terminal row
   * untouched. Only a non-terminal row is touched, so another verdict wins.
   */
  private async recordCallerAbandoned(callId: number): Promise<void> {
    try {
      await this.prisma.call.updateMany({
        where: {
          call_id: callId,
          final_status: { in: ['RINGING', 'FORWARDED_SCREENING'] },
        },
        data: {
          final_status: 'CALLER_ABANDONED',
          ended_at: new Date(),
          duration_seconds: 0,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Could not record caller abandonment for call ${callId}: ${(error as Error).message}`,
      );
    }
  }

  private clearSilence(session: ScreeningSession): void {
    if (session.silenceTimer) {
      clearTimeout(session.silenceTimer);
      session.silenceTimer = null;
    }
  }

  private clearTimers(session: ScreeningSession): void {
    this.clearSilence(session);
    this.clearAnswerTimer(session);
    this.clearSpeakEndFallback(session);
    if (session.persistTimer) {
      clearTimeout(session.persistTimer);
      session.persistTimer = null;
    }
    if (session.phantomTimer) {
      clearTimeout(session.phantomTimer);
      session.phantomTimer = null;
    }
    if (session.busyTimer) {
      clearTimeout(session.busyTimer);
      session.busyTimer = null;
    }
  }

  private silenceWindowMs(): number {
    return this.positiveInt('TELNYX_NAME_SILENCE_MS', SILENCE_WINDOW_MS);
  }

  private phantomSilenceMs(): number {
    return this.positiveInt('TELNYX_PHANTOM_SILENCE_MS', PHANTOM_SILENCE_MS);
  }

  private positiveInt(key: string, fallback: number): number {
    const raw = this.config.get<string>(key);
    if (raw === undefined || raw === null || raw.trim() === '') {
      return fallback;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }

  private async profileNameFor(userId: number): Promise<string> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { user_id: userId },
        select: { first_name: true, last_name: true },
      });
      return `${user?.first_name ?? ''} ${user?.last_name ?? ''}`.trim();
    } catch {
      return '';
    }
  }
}
