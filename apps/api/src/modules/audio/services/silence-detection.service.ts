import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';

import type { Call as CallRecord } from '@prisma/client';

import { PrismaService } from '../../../prisma/prisma.service';
import {
  CALL_FRAME_EVENT,
  CALL_STREAM_ENDED_EVENT,
  CALL_STREAM_STARTED_EVENT,
  CallStreamingService,
} from '../../telephony/services/call-streaming.service';
import type { ScreenedCallIdentity } from '../../telephony/services/call-streaming.service';
import { TelnyxCallControlService } from '../../telephony/services/telnyx-call-control.service';
import { VadProcessorService } from './vad-processor.service';
import {
  CALLER_ABANDONED_STATUS,
  PHANTOM_SILENCE_STATUS,
  SILENCE_THRESHOLD_MS,
} from './silence-detection.ports';
import type { RobocallHandoffPort } from './silence-detection.ports';

export { CALLER_ABANDONED_STATUS, PHANTOM_SILENCE_STATUS, SILENCE_THRESHOLD_MS };

/** Injection tokens for the two ports, so the defaults can be overridden. */
export const CALL_ALERT_PORT = Symbol('CALL_ALERT_PORT');
export const ROBOCALL_HANDOFF_PORT = Symbol('ROBOCALL_HANDOFF_PORT');

/**
 * Why the gate stopped watching a call.
 *
 * `screened` means speech was confirmed and the call moved on to robocall
 * analysis. `silent` and `abandoned` are terminal verdicts. The distinction
 * matters for RF-8: once speech has been handed off, a later hangup belongs to
 * the next stage and must not be relabelled `CALLER_ABANDONED`.
 */
type GateOutcome = 'screened' | 'silent' | 'abandoned';

interface SilenceGate {
  callControlId: string;
  userId: number;
  callId: number | null;
  vad: VadProcessorService;
  timer: ReturnType<typeof setTimeout> | null;
  answeredAtMs: number;
  frames: Buffer[];
  outcome: GateOutcome | null;
}

/**
 * Cap on retained audio per call (RF-12).
 *
 * The buffer only exists so confirmed speech can be handed to Spec 006. It is
 * bounded so a carrier that streams faster than real time cannot turn a 2.5 s
 * gate into an unbounded memory growth.
 */
const MAX_RETAINED_AUDIO_BYTES = 512 * 1024;

/**
 * Spec 005 RF-3 through RF-9: the post-answer silence gate.
 *
 * RF-11 is the framing that matters most here: this gate runs **after** the call
 * is answered and is deliberately independent of the 300 ms pre-answer filter
 * budget in AGENTS.md ﾂｧ8. Nothing in this class may be awaited on the normative
 * decision path.
 *
 * The gate subscribes to {@link CallStreamingService} rather than being called by
 * it. That keeps the dependency one-directional (audio -> telephony), so the
 * telephony module never has to know the audio module exists and no import cycle
 * forms (arch-avoid-circular-deps).
 */
@Injectable()
export class SilenceDetectionService implements OnModuleDestroy {
  private readonly logger = new Logger(SilenceDetectionService.name);
  private readonly gates = new Map<string, SilenceGate>();

  constructor(
    private readonly streaming: CallStreamingService,
    private readonly prisma: PrismaService,
    private readonly callControl: TelnyxCallControlService,
    @Inject(ROBOCALL_HANDOFF_PORT) private readonly robocall: RobocallHandoffPort,
  ) {
    this.streaming.on(CALL_STREAM_STARTED_EVENT, (callControlId: string, identity?: ScreenedCallIdentity) => {
      // With identity supplied the gate arms synchronously, so no media chunk
      // can slip through before the timer exists. Without it, fall back to the
      // lookup and accept that early frames are dropped.
      if (identity) {
        this.arm(callControlId, identity.userId, identity.callId);
        return;
      }
      void this.onStreamStartedWithoutIdentity(callControlId);
    });
    this.streaming.on(CALL_FRAME_EVENT, (callControlId: string, frame: Buffer) => {
      this.onFrame(callControlId, frame);
    });
    this.streaming.on(CALL_STREAM_ENDED_EVENT, (callControlId: string) => {
      void this.onStreamEnded(callControlId);
    });
  }

  get activeGateCount(): number {
    return this.gates.size;
  }

  hasGate(callControlId: string): boolean {
    return this.gates.has(callControlId);
  }

  /** RF-12 diagnostic: audio retained across all live gates. */
  get retainedAudioBytes(): number {
    let total = 0;
    for (const gate of this.gates.values()) {
      for (const frame of gate.frames) {
        total += frame.length;
      }
    }
    return total;
  }

  get maxRetainedAudioBytes(): number {
    return MAX_RETAINED_AUDIO_BYTES;
  }

  /**
   * RF-1, RF-3: arm the gate at answer time.
   *
   * RF-3 measures the 2.5 s "from answer", and the task plan's phrase "upon
   * receiving the first audio frame" is a later refinement of the same rule. The
   * spec wins: arming on answer also terminates a call whose media never arrives
   * at all, which a frame-triggered timer would leave ringing forever (RF-7).
   */
  private arm(callControlId: string, userId: number, callId: number): void {
    if (this.gates.has(callControlId)) {
      return;
    }

    this.gates.set(callControlId, {
      callControlId,
      userId,
      callId,
      vad: new VadProcessorService(),
      timer: null,
      answeredAtMs: Date.now(),
      frames: [],
      outcome: null,
    });

    // Armed immediately, so a stream that delivers nothing is still terminated.
    this.armTimer(callControlId);
  }

  /** Fallback path when the caller did not supply the call's identity. */
  private async onStreamStartedWithoutIdentity(callControlId: string): Promise<void> {
    if (this.gates.has(callControlId)) {
      return;
    }

    const call = await this.findCall(callControlId);
    if (!call) {
      // Nothing to hang up or record; the gate has no meaning without a row.
      return;
    }

    this.arm(callControlId, call.user_id, call.call_id);
  }

  /** RF-2: classify the frame and release the gate the moment speech is confirmed. */
  private onFrame(callControlId: string, frame: Buffer): void {
    const gate = this.gates.get(callControlId);
    if (!gate || gate.outcome !== null) {
      return;
    }

    this.retain(gate, frame);

    const verdict = gate.vad.process(frame);
    if (!verdict.speech) {
      return;
    }

    // RF-6: speech before the threshold cancels the timer and hands the captured
    // buffer onwards. From here the call is no longer this gate's concern.
    this.clearTimer(gate);
    gate.outcome = 'screened';

    // Copy before releasing: `release` empties the buffer, and handing off an
    // empty array would silently give Spec 006 nothing to classify.
    const audioFrames = [...gate.frames];
    this.release(gate);

    // Deliberately no user alert here.
    //
    // This gate cannot know whether the speech is a person or a recording, and
    // alerting on it would ring the user's phone for every robocall that gets
    // this far. Spec 006 RF-5 requires that a call terminated as
    // ROBOCALL_BLOCKED produces *no* notification, which is unsatisfiable once a
    // notification has already been sent. The alert therefore moved to the end of
    // the acoustic stage, where the caller is known to be human.
    void this.robocall.analyzeSpeech({
      callControlId: gate.callControlId,
      userId: gate.userId,
      // Passed so the acoustic stage can arm without a lookup, so no frame that
      // follows the hand-off is dropped.
      callId: gate.callId ?? undefined,
      audioFrames,
    });
    this.logger.log(
      `Speech confirmed on ${gate.callControlId}; silence gate released to robocall analysis.`,
    );
  }

  /** RF-8: the far end dropped before speaking. */
  private async onStreamEnded(callControlId: string): Promise<void> {
    const gate = this.gates.get(callControlId);
    if (!gate) {
      return;
    }

    // A gate that already handed off belongs to the next stage; its ending is not
    // a caller abandonment (RF-8 read together with RF-10).
    if (gate.outcome !== null) {
      this.gates.delete(callControlId);
      return;
    }

    this.clearTimer(gate);
    gate.outcome = 'abandoned';
    this.release(gate);
    this.gates.delete(callControlId);

    await this.finalise(gate, CALLER_ABANDONED_STATUS);
    // RF-5: no alert. The user was never told this call existed.
  }

  /** RF-3, RF-4: the threshold expired with no speech. */
  private async terminateForSilence(callControlId: string): Promise<void> {
    const gate = this.gates.get(callControlId);
    if (!gate || gate.outcome !== null) {
      return;
    }

    gate.outcome = 'silent';
    this.clearTimer(gate);
    this.release(gate);
    this.gates.delete(callControlId);

    await this.callControl.hangupCall(callControlId);
    await this.finalise(gate, PHANTOM_SILENCE_STATUS);
    // RF-5: no alert, no robocall handoff. Nothing the user can hear or see.
    this.logger.log(
      `Terminated ${callControlId} as ${PHANTOM_SILENCE_STATUS} after ${SILENCE_THRESHOLD_MS}ms of silence.`,
    );
  }

  private armTimer(callControlId: string): void {
    const gate = this.gates.get(callControlId);
    if (!gate) {
      return;
    }
    gate.timer = setTimeout(() => {
      void this.terminateForSilence(callControlId);
    }, SILENCE_THRESHOLD_MS);
  }

  private clearTimer(gate: SilenceGate): void {
    if (gate.timer) {
      clearTimeout(gate.timer);
      gate.timer = null;
    }
  }

  /** RF-12: keep the buffer bounded so it can never grow without limit. */
  private retain(gate: SilenceGate, frame: Buffer): void {
    if (frame.length === 0) {
      return;
    }
    let retained = this.retainedBytes(gate) + frame.length;
    while (retained > MAX_RETAINED_AUDIO_BYTES && gate.frames.length > 0) {
      retained -= gate.frames.shift()?.length ?? 0;
    }
    gate.frames.push(frame);
  }

  private retainedBytes(gate: SilenceGate): number {
    let total = 0;
    for (const frame of gate.frames) {
      total += frame.length;
    }
    return total;
  }

  /** Drops every buffer reference. */
  private release(gate: SilenceGate): void {
    gate.frames = [];
    gate.vad.reset();
  }

  /**
   * Writes the terminal status and duration.
   *
   * Duration is measured from answer rather than from ingestion, so the record
   * reflects the screening window the user actually experienced.
   */
  private async finalise(gate: SilenceGate, status: string): Promise<void> {
    if (gate.callId === null) {
      return;
    }

    const endedAt = new Date();
    const durationSeconds = Math.max(
      0,
      Math.round((endedAt.getTime() - gate.answeredAtMs) / 1000),
    );

    try {
      await this.prisma.call.update({
        where: { call_id: gate.callId },
        data: { final_status: status, ended_at: endedAt, duration_seconds: durationSeconds },
      });
    } catch (error) {
      // The call is already hung up on Telnyx's side; failing to write the row
      // is a diagnostic, never a reason to retry the hangup.
      this.logger.error(
        `Failed to record ${status} for ${gate.callControlId}: ${(error as Error).message}`,
      );
    }
  }

  private async findCall(callControlId: string): Promise<CallRecord | null> {
    try {
      return await this.prisma.call.findUnique({
        where: { telnyx_call_control_id: callControlId },
      });
    } catch (error) {
      this.logger.error(
        `Failed to load call ${callControlId}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /** RF-12: nothing outlives the process. */
  async disposeAll(): Promise<void> {
    for (const gate of [...this.gates.values()]) {
      this.clearTimer(gate);
      this.release(gate);
    }
    this.gates.clear();
  }

  async onModuleDestroy(): Promise<void> {
    await this.disposeAll();
  }
}
