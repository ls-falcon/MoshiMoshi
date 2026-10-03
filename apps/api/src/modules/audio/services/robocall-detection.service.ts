import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';

import { PrismaService } from '../../../prisma/prisma.service';
import {
  CALL_FRAME_EVENT,
  CALL_STREAM_ENDED_EVENT,
  CallStreamingService,
} from '../../telephony/services/call-streaming.service';
import { TelnyxCallControlService } from '../../telephony/services/telnyx-call-control.service';
import { AcousticFeatureExtractorService } from './acoustic-feature-extractor.service';
import { RobocallClassifierService } from './robocall-classifier.service';
import { ToneDetectorService } from './tone-detector.service';
import { CALL_ALERT_PORT } from './silence-detection.service';
import type { CallAlertPort } from './silence-detection.ports';
import {
  CALLER_ABANDONED_STATUS,
  MAX_ANALYSIS_SPEECH_MS,
  ROBOCALL_BLOCKED_STATUS,
} from './robocall-detection.ports';
import type {
  ScreeningHandoffPort,
  ScreeningHandoff,
} from './robocall-detection.ports';

export { MAX_ANALYSIS_SPEECH_MS, ROBOCALL_BLOCKED_STATUS };
export const SCREENING_HANDOFF_PORT = Symbol('SCREENING_HANDOFF_PORT');

/** Cap on retained speech per call (RF-13), mirroring the silence gate. */
const MAX_RETAINED_AUDIO_BYTES = 512 * 1024;

/** Frames shorter than this are dropped rather than analysed (RF-7). */
const MIN_USABLE_FRAME_BYTES = 2;
/** Below this energy a frame is treated as digital silence, not corruption. */
const SILENCE_ENERGY_DBFS = -70;
/** Loud unvoiced frames tolerated before the audio is declared unanalysable. */
const CORRUPTION_FRAME_THRESHOLD = 15;
/**
 * Frames that must be analysed before a pre-recorded verdict may be issued
 * (200 ms at 20 ms frames). See the guard in `consume`.
 */
const MIN_ANALYSIS_FRAMES = 10;

type AnalysisOutcome = 'blocked' | 'screened' | 'abandoned';

interface AnalysisSession {
  callControlId: string;
  userId: number;
  callId: number | null;
  extractor: AcousticFeatureExtractorService;
  toneDetector: ToneDetectorService;
  /** Accumulated speech analysed so far, milliseconds (RF-6, RF-11). */
  speechMs: number;
  frames: Buffer[];
  retainedBytes: number;
  /** Unbroken run of audible frames with no pitch; RF-7 routes these to human. */
  consecutiveUnvoiced: number;
  outcome: AnalysisOutcome | null;
  startedAtMs: number;
}

/**
 * Spec 006 RF-1 through RF-9: the second-stage acoustic filter.
 *
 * ## Why this listens to the stream itself
 *
 * Spec 005 hands over the speech it had buffered at the moment it detected voice
 * (RF-6 of that spec), but the acoustic stage needs to keep listening: RF-6 here
 * counts speech up to 3.0 seconds, which is longer than the handover buffer. So
 * this service subscribes to the media stream directly and treats the handover as
 * the signal to *start*, not the complete input.
 *
 * ## Two independent verdicts
 *
 * A sustained DTMF or carrier tone (RF-2) and a pre-recorded recording (RF-3) are
 * different failure modes with different evidence, so they are checked separately
 * and both terminate. Everything that is neither is human, and the safe direction
 * for "human" matters: RF-7 is explicit that unanalysable audio must be treated as
 * human so a real user is never hung up on by a codec artefact.
 *
 * ## RF-12
 *
 * This runs post-answer and is never awaited on the pre-answer path, so its cost
 * does not touch the 300 ms normative filter budget in AGENTS.md §8.
 */
@Injectable()
export class RobocallDetectionService implements OnModuleDestroy {
  private readonly logger = new Logger(RobocallDetectionService.name);
  private readonly sessions = new Map<string, AnalysisSession>();

  constructor(
    private readonly streaming: CallStreamingService,
    private readonly prisma: PrismaService,
    private readonly callControl: TelnyxCallControlService,
    @Inject(CALL_ALERT_PORT) private readonly alert: CallAlertPort,
    @Inject(SCREENING_HANDOFF_PORT) private readonly screening: ScreeningHandoffPort,
  ) {
    this.streaming.on(CALL_FRAME_EVENT, (callControlId: string, frame: Buffer) => {
      this.onFrame(callControlId, frame);
    });
    this.streaming.on(CALL_STREAM_ENDED_EVENT, (callControlId: string) => {
      void this.onStreamEnded(callControlId);
    });
  }

  get activeAnalysisCount(): number {
    return this.sessions.size;
  }

  /** RF-13: audio retained across all live sessions. */
  get retainedAudioBytes(): number {
    let total = 0;
    for (const session of this.sessions.values()) {
      total += session.retainedBytes;
    }
    return total;
  }

  /**
   * RF-1, RF-8. Entry point from the Spec 005 silence gate.
   *
   * The handover is idempotent per call: a redelivered or duplicated handoff must
   * not restart analysis and lose the speech already accumulated.
   */
  async analyzeSpeech(handoff: {
    callControlId: string;
    userId: number;
    callId?: number;
    audioFrames: Buffer[];
  }): Promise<void> {
    if (this.sessions.has(handoff.callControlId)) {
      return;
    }

    // With `callId` supplied the session is registered synchronously, so the
    // frames that follow the hand-off cannot slip past it. Without it, fall back
    // to the lookup and accept that the earliest frames are dropped.
    let callId = handoff.callId ?? null;
    if (callId === null) {
      callId = (await this.findCall(handoff.callControlId))?.call_id ?? null;
    }

    const session: AnalysisSession = {
      callControlId: handoff.callControlId,
      userId: handoff.userId,
      callId,
      extractor: new AcousticFeatureExtractorService(),
      toneDetector: new ToneDetectorService(),
      speechMs: 0,
      frames: [],
      retainedBytes: 0,
      consecutiveUnvoiced: 0,
      outcome: null,
      startedAtMs: Date.now(),
    };
    this.sessions.set(handoff.callControlId, session);

    // Analyse the handover buffer first: it may already hold enough to decide.
    for (const frame of handoff.audioFrames) {
      this.consume(session, frame);
      if (session.outcome !== null) {
        return;
      }
    }
  }

  /** RF-1, RF-2, RF-3, RF-6, RF-7: one frame of live media. */
  private onFrame(callControlId: string, frame: Buffer): void {
    const session = this.sessions.get(callControlId);
    if (!session || session.outcome !== null) {
      return;
    }
    this.consume(session, frame);
  }

  /** Runs the three checks in priority order and concludes at most one outcome. */
  private consume(session: AnalysisSession, frame: Buffer): void {
    if (frame.length < MIN_USABLE_FRAME_BYTES) {
      // A dropped or empty chunk is not speech and is not evidence either way;
      // it simply does not advance the analysis window.
      return;
    }

    this.retain(session, frame);

    // RF-2 first: a continuous tone is not a recording, it is not speech at all,
    // and it must be terminated faster than any confidence score could resolve.
    //
    // A detected tone frame is also excluded from the speech classifier below. A
    // DTMF pair is perfectly stable and perfectly tonal, so the classifier scores
    // it as maximally machine-like — which would terminate a 200 ms keypress
    // through the wrong rule. Tone and speech are disjoint evidence.
    const toneVerdict = session.toneDetector.push(frame);
    if (toneVerdict.isTone) {
      if (session.toneDetector.sustainedToneDetected) {
        void this.terminateRobocall(session, 1, 'tone');
      }
      return;
    }

    let features;
    try {
      features = session.extractor.process(frame);
    } catch {
      // RF-7: an analysis failure must never become a hangup.
      this.release(session);
      void this.advanceToScreening(session, 'unanalysable_audio');
      return;
    }

    if (features.pitchHz === 0) {
      if (features.energyDbfs <= SILENCE_ENERGY_DBFS) {
        // True silence: no signal at all. It is not speech, so it does not advance
        // the window, but nothing has gone wrong either. The buffer is left alone
        // because the frames already collected are still the speech to hand over.
        return;
      }
      // Audible but carrying no pitch. A single fricative is ordinary speech, so
      // this only counts toward corruption after a long unbroken run; a codec
      // artefact produces exactly that (RF-7).
      session.consecutiveUnvoiced += 1;
      if (session.consecutiveUnvoiced >= CORRUPTION_FRAME_THRESHOLD) {
        void this.advanceToScreening(session, 'unanalysable_audio');
      }
      return;
    }

    session.consecutiveUnvoiced = 0;
    session.speechMs += frameDurationMs(frame);

    const snapshot = session.extractor.snapshot();
    // Minimum evidence before a pre-recorded verdict is allowed at all.
    //
    // Variance over one or two frames is zero *by construction*, which reads as
    // "perfectly stable" and therefore maximally machine-like. Classifying that
    // would hang up on the first syllable of every human caller. Repetitiveness is
    // only meaningful over a window, so no verdict is issued before this many
    // frames have been analysed. The tone path is unaffected: RF-2 has its own
    // 300 ms sustain requirement.
    if (snapshot.framesAnalyzed >= MIN_ANALYSIS_FRAMES) {
      const classification = this.classifier.classify(snapshot);
      if (classification.verdict === 'ROBOCALL') {
        void this.terminateRobocall(session, classification.confidence, 'prerecorded');
        return;
      }
    }

    if (session.speechMs >= MAX_ANALYSIS_SPEECH_MS) {
      void this.advanceToScreening(session, 'analysis_window_elapsed');
    }
  }

  private readonly classifier = new RobocallClassifierService();

  /**
   * RF-4, RF-5, RF-13: hang up and record, silently.
   *
   * No alert and no screening hand-off: RF-5 requires the user to learn about this
   * call from the history, not from a ringing phone.
   */
  private async terminateRobocall(
    session: AnalysisSession,
    confidence: number,
    reason: 'tone' | 'prerecorded',
  ): Promise<void> {
    if (session.outcome !== null) {
      return;
    }
    session.outcome = 'blocked';
    this.close(session);

    await this.callControl.hangupCall(session.callControlId);
    await this.finalise(session, ROBOCALL_BLOCKED_STATUS, reason === 'tone' ? 1 : confidence);
    this.logger.log(
      `Terminated ${session.callControlId} as ${ROBOCALL_BLOCKED_STATUS} (${reason}, confidence ${confidence.toFixed(2)}).`,
    );
  }

  /**
   * RF-6, RF-7: classify the caller as human and advance.
   *
   * This is the only path that alerts the user. It is deliberately here, at the end
   * of the acoustic stage, rather than in Spec 005 at speech detection: at that
   * point a recording and a person are indistinguishable, so alerting would ring
   * the phone for every robocall that reached the gate (RF-5).
   */
  private async advanceToScreening(
    session: AnalysisSession,
    reason: ScreeningHandoff['reason'],
  ): Promise<void> {
    if (session.outcome !== null) {
      return;
    }
    session.outcome = 'screened';
    const audioFrames = [...session.frames];
    this.close(session);

    void this.alert.notifyIncomingCall({
      callControlId: session.callControlId,
      userId: session.userId,
    });
    void this.screening.beginScreening({
      callControlId: session.callControlId,
      userId: session.userId,
      reason,
      audioFrames,
    });
    this.logger.log(`Advanced ${session.callControlId} to screening (${reason}).`);
  }

  /** RF-9: the far end dropped while analysis was running. */
  private async onStreamEnded(callControlId: string): Promise<void> {
    const session = this.sessions.get(callControlId);
    if (!session) {
      return;
    }
    if (session.outcome !== null) {
      // Already concluded; the call record is not ours to relabel.
      this.sessions.delete(callControlId);
      return;
    }

    session.outcome = 'abandoned';
    this.close(session);
    this.sessions.delete(callControlId);

    // RF-9 is explicit: no redundant hangup, because the caller is already gone.
    await this.finalise(session, CALLER_ABANDONED_STATUS, null);
  }

  /** RF-13: bound the buffer and drop the oldest audio when it overflows. */
  private retain(session: AnalysisSession, frame: Buffer): void {
    while (session.retainedBytes + frame.length > MAX_RETAINED_AUDIO_BYTES && session.frames.length > 0) {
      session.retainedBytes -= session.frames.shift()?.length ?? 0;
    }
    session.frames.push(frame);
    session.retainedBytes += frame.length;
  }

  /** RF-13: drop every buffer reference. */
  private release(session: AnalysisSession): void {
    session.frames = [];
    session.retainedBytes = 0;
  }

  /** Removes the session and resets its detectors. */
  private close(session: AnalysisSession): void {
    this.release(session);
    session.extractor.reset();
    session.toneDetector.reset();
    this.sessions.delete(session.callControlId);
  }

  /**
   * RF-4: records the verdict, and the confidence when there is one.
   *
   * `robocall_confidence` stays null for a caller hangup, which keeps "we never
   * scored this call" distinguishable from "we scored it as human".
   */
  private async finalise(
    session: AnalysisSession,
    status: string,
    confidence: number | null,
  ): Promise<void> {
    if (session.callId === null) {
      return;
    }

    const endedAt = new Date();
    const durationSeconds = Math.max(
      0,
      Math.round((endedAt.getTime() - session.startedAtMs) / 1000),
    );

    try {
      await this.prisma.call.update({
        where: { call_id: session.callId },
        data: {
          final_status: status,
          ended_at: endedAt,
          duration_seconds: durationSeconds,
          ...(confidence === null ? {} : { robocall_confidence: confidence }),
        },
      });
    } catch (error) {
      // The carrier-side hangup already happened; a failed write is a
      // diagnostic, never a reason to retry the command.
      this.logger.error(
        `Failed to record ${status} for ${session.callControlId}: ${(error as Error).message}`,
      );
    }
  }

  private async findCall(callControlId: string) {
    try {
      return await this.prisma.call.findUnique({
        where: { telnyx_call_control_id: callControlId },
      });
    } catch (error) {
      this.logger.error(`Failed to load call ${callControlId}: ${(error as Error).message}`);
      return null;
    }
  }

  /** RF-13: nothing outlives the process. */
  async disposeAll(): Promise<void> {
    for (const session of [...this.sessions.values()]) {
      this.close(session);
    }
    this.sessions.clear();
  }

  /** RF-13: cap on retained speech per call. */
  get maxRetainedAudioBytes(): number {
    return MAX_RETAINED_AUDIO_BYTES;
  }

  async onModuleDestroy(): Promise<void> {
    await this.disposeAll();
  }
}

/** Frame duration in milliseconds, derived from its length. */
function frameDurationMs(frame: Buffer): number {
  return (frame.length / 2 / 16000) * 1000;
}
