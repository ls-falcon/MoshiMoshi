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

/**
 * Spec 018 RF-5 (2026-11-04): once the transcript already matches the profile
 * name there is nothing left to wait for. The 5 s window exists to avoid cutting
 * a name mid-sentence, so it is cut to this grace instead — long enough to absorb
 * a trailing fragment, short enough that the caller does not hear dead air.
 */
export const NAME_MATCH_GRACE_MS = 800;

/**
 * Spec 021 RF-24 (2026-11-04): how long a phrase waits for the caller to answer
 * before the user is allowed to speak again anyway. A caller who says nothing
 * must not lock the user out of the assistant for the rest of the call.
 */
export const REPLY_GATE_TIMEOUT_MS = 10_000;

/** Spec 018: no speech at all after a greeting drops the call. */
export const PHANTOM_SILENCE_MS = 10_000;

/** Spec 018: terminal status for a caller who never spoke to the assistant. */
export const PHANTOM_SILENCE_STATUS = 'PHANTOM_SILENCE';

/** Lower bound for the fallback: below this a missing event is just latency. */
export const SPEAK_END_FALLBACK_MIN_MS = 4_000;
/** Upper bound: past this the event is treated as lost rather than late. */
export const SPEAK_END_FALLBACK_MAX_MS = 15_000;

/**
 * Fallback when `call.speak.ended` is late or missing (observed in the wild).
 *
 * A single constant was wrong in both directions. At 4 s it was shorter than the
 * reason prompt — a five-word question needs 5-6 s to reach the event — so every
 * call opened its window early and logged a false warning. Longer prompts could
 * open the window while the caller was still listening, which starts the silence
 * timer against speech that never had a chance to happen.
 *
 * The budget follows the text at the measured rate of the configured voice: the
 * name question (77 chars) took about 6 s from send to event on a live call, and
 * the reason question is roughly 100 chars. The formula keeps a margin above
 * that, because a budget a few hundred milliseconds short reintroduces the early
 * window it exists to prevent.
 */
export function speakEndFallbackMs(text: string): number {
  const estimated = 2_500 + 80 * text.length;
  return Math.min(
    SPEAK_END_FALLBACK_MAX_MS,
    Math.max(SPEAK_END_FALLBACK_MIN_MS, estimated),
  );
}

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
  /** Spec 018 RF-5: shortens the name window once the transcript already matches. */
  nameMatchTimer: NodeJS.Timeout | null;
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
  /**
   * Spec 021 (diagnostic): how many utterances this call has spoken. The token
   * minted from it is echoed by the carrier on `call.speak.ended`, which is how an
   * interrupted prompt will be told apart from the phrase that replaced it.
   */
  utterances: number;
  /**
   * Spec 021 RF-9, RF-24: the informational phrase spoken on this call, and
   * whether the caller has replied to it. The gate opens only once the phrase has
   * ended **and** a real fragment arrived, so a fragment heard over the phrase
   * does not count on its own. Null when no phrase is pending.
   *
   * `interruptedPrompt` is the Phase 2 correlation fix: Telnyx stamps the
   * cancelled question's `call.speak.ended` with the newest `client_state`, so it
   * arrives looking exactly like the phrase's own end. It is always the first, and
   * `seenEventIds` keeps a retried delivery from being counted twice.
   */
  injection: {
    interruptedPrompt: boolean;
    phraseEnded: boolean;
    replySeen: boolean;
    seenEventIds: Set<string>;
    timer: NodeJS.Timeout | null;
    /** Opens the gate after silence, so a mute caller cannot lock the user out. */
    replyTimer: NodeJS.Timeout | null;
  } | null;
  /**
   * Spec 009 RF-24: the user has spoken through the assistant on this call, so the
   * exchange restarts the decision window. Sticky for the life of the call: a user
   * who never uses the assistant keeps the plain 20 s behaviour.
   */
  ttsUsed: boolean;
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
      nameMatchTimer: null,
      answerTimer: null,
      speakEndFallback: null,
      persistTimer: null,
      busyMailbox: false,
      busyTimer: null,
      promptText: '',
      transcriptionFailed: false,
      offered: false,
      utterances: 0,
      injection: null,
      ttsUsed: false,
    };
    this.sessions.set(callControlId, session);

    const transcriptionStarted = await this.callControl.startTranscription(callControlId);
    this.voicemail.setTranscriptionActive(callControlId, transcriptionStarted);
    this.logger.log(`Assistant screening started for ${callControlId} (user ${userId}).`);
    if (!transcriptionStarted) {
      // Spec 005 RF-9: never hang up because the transcriber is unavailable.
      // The session falls through to the offer (or the BUSY mailbox) instead.
      session.transcriptionFailed = true;
      this.logger.error(
        `transcription_start was refused for ${callControlId}; screening will not wait for speech.`,
      );
    }
    const spoken = await this.callControl.speak(callControlId, ASSISTANT_NAME_GREETING, {
      clientState: this.nextUtterance(session, 'name'),
    });
    if (!spoken) {
      this.logger.warn(`Name greeting could not be spoken for ${callControlId}.`);
      // No prompt means no answer to wait for; offer the call with UNKNOWN.
      await this.finalizeName(callControlId, session);
      return;
    }
    session.promptText = ASSISTANT_NAME_GREETING;
    // The answer window opens when the prompt ends, never before: arming it here
    // started the silence timer against a prompt the caller was still hearing,
    // which only worked while the fallback was short enough to fire first.
    this.armSpeakEndFallback(callControlId, session, ASSISTANT_NAME_GREETING);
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

  private armSpeakEndFallback(
    callControlId: string,
    session: ScreeningSession,
    prompt: string,
  ): void {
    this.clearSpeakEndFallback(session);
    session.speakEndFallback = setTimeout(() => {
      session.speakEndFallback = null;
      this.logger.warn(
        `No call.speak.ended for ${callControlId}; opening the ${session.phase} window by fallback.`,
      );
      void this.openAnswerWindow(callControlId, session);
    }, speakEndFallbackMs(prompt));
    session.speakEndFallback.unref?.();
  }

  private clearSpeakEndFallback(session: ScreeningSession): void {
    if (session.speakEndFallback) {
      clearTimeout(session.speakEndFallback);
      session.speakEndFallback = null;
    }
  }

  /**
   * The screening in force for a call, for a client that connects late.
   *
   * Spec 009 RF-8: the live frames are broadcasts, so a socket that was down when
   * the name was resolved never learns the result. This returns the same payload
   * the broadcast would have sent, built from the session still in memory.
   */
  snapshotFor(callControlId: string): ScreeningUpdatePayload | null {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return null;
    }
    return {
      type: SCREENING_TRANSCRIPT_TYPE,
      callControlId,
      nameMatch: session.nameMatch,
      fragments: [...session.fragments],
    };
  }

  /** `call.transcription`: append, broadcast, and reset the silence window. */
  async handleTranscription(    callControlId: string,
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

    // Spec 021: once the offer closes the mailbox owns the call, and the expiry
    // path does not signal the assistant. Without this the screening transcript
    // absorbs the voicemail the caller leaves, because a late fragment arrives
    // after `voicemail.isActive` has already turned false.
    if (session.offered && !this.answerOffer.hasOpenOffer(callControlId)) {
      this.logger.log(
        `Releasing screening for ${callControlId}: the offer is closed and the mailbox owns the call.`,
      );
      await this.release(callControlId);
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
      this.armNameMatchGrace(callControlId, session);
    } else {
      session.reasonText = `${session.reasonText} ${text}`.trim();
    }

    const fragment: ScreeningTranscriptFragment = { text: text.trim(), sequence: session.sequence++ };
    session.fragments.push(fragment);

    // Spec 021 RF-24: a fragment counts as the reply to an injected phrase, but
    // the gate only opens when the phrase has ended as well.
    if (session.injection !== null) {
      session.injection.replySeen = true;
      if (session.injection.phraseEnded) {
        if (session.injection.timer) {
          clearTimeout(session.injection.timer);
          session.injection.timer = null;
        }
        if (session.injection.replyTimer) {
          clearTimeout(session.injection.replyTimer);
          session.injection.replyTimer = null;
        }
        session.injection = null;
      }
    }
    // Spec 009 RF-8: the caller has started giving the reason, so restart the
    // decision window from here. Without this the user is deciding against the
    // seconds already spent listening to the assistant.
    //
    // Spec 009 RF-24 (2026-11-04): once the user has spoken through the assistant,
    // every accepted fragment restarts it, so the clock the user acts against
    // starts when the caller stops talking. A user who never uses TTS keeps the
    // original behaviour: only the first fragment restarts the window.
    const restartOffer =
      firstReasonFragment || (session.ttsUsed && session.phase === 'reason');
    const deadline = restartOffer ? this.answerOffer.extendOffer(callControlId) : null;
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

  /**
   * Spec 018 RF-5: a name that already matches needs no more silence.
   *
   * The 5 s window is kept for an answer that does not match yet — the caller may
   * still be about to finish it — but once the profile name is in the transcript,
   * waiting only makes the caller listen to dead air. A new matching fragment
   * restarts the grace.
   */
  private armNameMatchGrace(
    callControlId: string,
    session: ScreeningSession,
  ): void {
    if (compareNames(session.nameText, session.profileName) !== 'MATCH') {
      return;
    }
    if (session.nameMatchTimer) {
      clearTimeout(session.nameMatchTimer);
    }
    session.nameMatchTimer = setTimeout(() => {
      session.nameMatchTimer = null;
      void this.finalizeName(callControlId, session);
    }, NAME_MATCH_GRACE_MS);
    session.nameMatchTimer.unref?.();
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

    // Speak first. Provisioning the offer costs a carrier number lookup (up to
    // 800 ms), two database writes and an FCM push, and none of it is something
    // the caller should wait through before hearing a question about their call.
    const spoken = await this.callControl.speak(callControlId, ASSISTANT_REASON_GREETING, {
      clientState: this.nextUtterance(session, 'reason'),
    });
    if (spoken) {
      session.promptText = `${session.promptText} ${ASSISTANT_REASON_GREETING}`.trim();
      // No phantom after an offer (Spec 005 RF-5): the caller may be silent while
      // the user decides, and the offer deadline is what bounds that wait. A BUSY
      // call arms its mailbox window when the prompt ends (handleSpeakEnded).
      this.armSpeakEndFallback(callControlId, session, ASSISTANT_REASON_GREETING);
    }

    await this.flushPersist(session);

    // Spec 018 decision B: notify the user on MATCH, MISMATCH and UNKNOWN.
    // Spec 022 RF-3, RF-4: BUSY only offers a match; everything else still gets
    // the reason question and then goes to the mailbox.
    const shouldOffer = session.profileStatus !== 'BUSY' || session.nameMatch === 'MATCH';
    if (shouldOffer) {
      session.offered = true;
      try {
        await this.answerOffer.beginScreening({
          callControlId,
          userId: session.userId,
          reason: 'assistant_completed',
          nameMatch: session.nameMatch,
        });
      } catch (error) {
        // The caller already heard the question and has no offer to answer: hand
        // them to the mailbox instead of leaving a call with no owner. The
        // greeting queues behind the question rather than cutting it.
        this.logger.warn(
          `Offer could not be created for ${callControlId}: ${(error as Error).message}; handing the caller to the mailbox.`,
        );
        await this.handBusyCallToMailbox(callControlId, session);
        return;
      }
    } else {
      session.busyMailbox = true;
      this.logger.log(
        `BUSY profile: ${callControlId} has no name match (${session.nameMatch}); the offer is withheld.`,
      );
    }
    await this.broadcast(callControlId, session);

    if (!spoken && session.busyMailbox) {
      // Without the reason prompt there is nothing to wait for, and BUSY has no
      // offer on screen: the mailbox takes over now.
      await this.handBusyCallToMailbox(callControlId, session);
    }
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

  /**
   * Spec 021 (diagnostic): mints the token the carrier echoes on
   * `call.speak.ended`.
   *
   * The events carry no per-utterance id, so this is the only field that can
   * distinguish the prompt an injected phrase interrupted from the phrase that
   * replaced it. Nothing branches on it yet; the first interrupted live call
   * settles whether the carrier echoes the interrupted utterance's token or the
   * latest one set on the call.
   */
  private nextUtterance(
    session: ScreeningSession,
    kind: 'name' | 'reason',
  ): Record<string, unknown> {
    session.utterances += 1;
    return { k: 'prompt', s: kind, n: session.utterances };
  }

  /**
   * Spec 021 (diagnostic): a token for the phrase another service speaks on this
   * call, numbered from the same per-call sequence as the prompts. Keeping one
   * counter makes the log for a single call read as an ordered list of every
   * utterance, which is what the correlation decision needs.
   */
  injectionToken(callControlId: string): Record<string, unknown> | null {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return null;
    }
    session.utterances += 1;
    return { k: 'inject', n: session.utterances };
  }

  /**
   * Spec 021 RF-22, RF-9: whether the user may speak on this call right now.
   *
   * The name stage is mandatory, so submissions are refused while its question is
   * being asked or answered (RF-22). After a phrase, the next submission waits for
   * the caller's reply (RF-9), which is only complete once the phrase ended and a
   * fragment arrived (RF-24). With no live transcription the reply can never
   * arrive, so the wait is skipped (RF-25).
   */
  canInjectPhrase(
    callControlId: string,
  ):
    | { allowed: true }
    | { allowed: false; reason: 'not_screening' | 'name_stage' | 'awaiting_reply' } {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return { allowed: false, reason: 'not_screening' };
    }
    if (session.phase === 'awaiting_name_speech' || session.phase === 'name') {
      return { allowed: false, reason: 'name_stage' };
    }
    if (session.injection !== null) {
      return { allowed: false, reason: 'awaiting_reply' };
    }
    return { allowed: true };
  }

  /**
   * Spec 021 RF-9: a phrase is now playing, so the next submission waits for the
   * caller to reply. RF-25: when transcription failed there is nothing to wait
   * for, so no gate is set.
   *
   * The phase at this moment decides how the carrier's events are read: if the
   * reason question was still being spoken, interrupting it produces an extra
   * `call.speak.ended` that must not be mistaken for the phrase's own end.
   */
  beginInjection(callControlId: string, phrase: string): void {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return;
    }

    // Spec 009 RF-24: from here on the exchange restarts the decision window.
    session.ttsUsed = true;
    if (session.injection?.replyTimer) {
      clearTimeout(session.injection.replyTimer);
    }

    if (session.transcriptionFailed) {
      session.injection = null;
      return;
    }

    const injection: NonNullable<ScreeningSession['injection']> = {
      interruptedPrompt: session.phase === 'awaiting_reason_speech',
      phraseEnded: false,
      replySeen: false,
      seenEventIds: new Set(),
      timer: null,
      replyTimer: null,
    };

    // Safety net: if the carrier reports only the interrupted question and never
    // the phrase, the gate would stay shut for the rest of the call. The same
    // budget the prompt fallback uses opens it.
    injection.timer = setTimeout(() => {
      injection.timer = null;
      if (this.sessions.get(callControlId)?.injection !== injection) {
        return;
      }
      this.finishInjection(
        this.sessions.get(callControlId) as ScreeningSession,
      );
    }, speakEndFallbackMs(phrase) + 2_000);
    injection.timer.unref?.();

    session.injection = injection;
  }

  /**
   * Spec 021 RF-24: a `call.speak.ended` arrived for this call.
   *
   * @returns true when the event ended the phrase itself, false when it belonged
   * to the interrupted question or repeated an event already counted.
   */
  markInjectionPhraseEnded(callControlId: string, eventId?: string): boolean {
    const session = this.sessions.get(callControlId);
    if (!session?.injection) {
      // No gate (transcription unavailable, or the session is gone): the first
      // event is the phrase's end by definition.
      return true;
    }

    const injection = session.injection;
    if (eventId !== undefined) {
      if (injection.seenEventIds.has(eventId)) {
        return false;
      }
      injection.seenEventIds.add(eventId);
    }

    if (injection.interruptedPrompt) {
      // The cancelled question's own end, always first.
      injection.interruptedPrompt = false;
      return false;
    }

    this.finishInjection(session);
    return true;
  }

  /** Marks the phrase as ended and releases the gate if the reply is in. */
  private finishInjection(session: ScreeningSession): void {
    const injection = session.injection;
    if (!injection || injection.phraseEnded) {
      return;
    }
    if (injection.timer) {
      clearTimeout(injection.timer);
      injection.timer = null;
    }
    injection.phraseEnded = true;
    if (injection.replySeen) {
      session.injection = null;
      return;
    }

    // Spec 021 RF-24: silence counts as a reply after this long, so a caller who
    // says nothing does not lock the user out of the assistant until the call ends.
    injection.replyTimer = setTimeout(() => {
      injection.replyTimer = null;
      if (session.injection === injection) {
        session.injection = null;
      }
    }, REPLY_GATE_TIMEOUT_MS);
    injection.replyTimer.unref?.();
  }

  /**
   * Spec 009 RF-24: the user is interacting through the assistant, so the decision
   * window restarts from now. Both ends of a phrase and the caller's replies go
   * through here; the registry clamps the new deadline to the screening cap.
   */
  async extendForInteraction(callControlId: string): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return;
    }
    const deadline = this.answerOffer.extendOffer(callControlId);
    if (deadline) {
      await this.broadcast(callControlId, session, deadline.getTime());
    }
  }

  /**
   * Spec 021 RF-23: the user's phrase replaced the reason question, so the answer
   * window has to open now.
   *
   * The question is never repeated (RF-6), and without this the session would stay
   * in `awaiting_reason_speech` and drop every fragment the caller says next.
   */
  async markPromptSuperseded(callControlId: string): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session || session.phase !== 'awaiting_reason_speech') {
      return;
    }
    this.clearSpeakEndFallback(session);
    await this.openAnswerWindow(callControlId, session);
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
    if (session.nameMatchTimer) {
      clearTimeout(session.nameMatchTimer);
      session.nameMatchTimer = null;
    }
    if (session.injection?.timer) {
      clearTimeout(session.injection.timer);
      session.injection.timer = null;
    }
    if (session.injection?.replyTimer) {
      clearTimeout(session.injection.replyTimer);
      session.injection.replyTimer = null;
    }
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
