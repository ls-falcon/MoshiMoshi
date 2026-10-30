import { Inject, Injectable, Logger } from '@nestjs/common';
import { isConfidentDeepfake } from '@moshimoshi/shared';
import type { DeepfakeVerdict, ScreeningUpdatePayload } from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';
import { SCREENING_UPDATE_PORT } from './assistant-screening.service';
import type { ScreeningUpdatePort } from './assistant-screening.service';
import type { ParsedDeepfake } from './call-event-parser.service';
import { PHANTOM_SILENCE_STATUS } from './assistant-screening.service';
import { TERMINAL_CALL_STATUSES } from './inbound-call.service';
import { TelnyxCallControlService } from './telnyx-call-control.service';

/** Terminal status written when a confident synthetic voice is detected (RF-3). */
export const ROBOCALL_BLOCKED_STATUS = 'ROBOCALL_BLOCKED';

/**
 * Spec 006: the carrier's synthetic-voice verdict, applied.
 *
 * ## One verdict, three outcomes
 *
 * Telnyx classifies the remote party's audio while the call runs and reports once.
 * `fake` with a high score *and* high consistency ends the call; anything weaker is
 * shown to the user, because hanging up on a real person is the worse error. A
 * `silence_timeout` is not a verdict about a voice at all — it means nothing was
 * analysable — so it falls back to Spec 005's phantom-silence rule. An error is a
 * diagnostic and never affects the call.
 *
 * ## Why it does not own the answer command
 *
 * Requesting the classification is the webhook controller's job (it answers the
 * call); this service only consumes the result. That keeps the failure path for a
 * rejected parameter in one place, next to the command that carries it.
 */
@Injectable()
export class DeepfakeScreeningService {
  private readonly logger = new Logger(DeepfakeScreeningService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly callControl: TelnyxCallControlService,
    @Inject(SCREENING_UPDATE_PORT) private readonly updates: ScreeningUpdatePort,
  ) {}

  /** `call.deepfake_detection.result` (RF-3 through RF-6, RF-9, RF-10). */
  async handleResult(callControlId: string, parsed: ParsedDeepfake): Promise<void> {
    if (parsed.result === null) {
      return;
    }

    const verdict: DeepfakeVerdict = {
      result: parsed.result,
      score: parsed.score,
      consistency: parsed.consistency,
    };

    const call = await this.findCall(callControlId);
    if (!call) {
      return;
    }

    if (parsed.result === 'silence_timeout') {
      await this.applySilence(callControlId, call.call_id, call.final_status);
      return;
    }

    await this.persist(call.call_id, verdict);
    await this.recordConfidence(call.call_id, verdict);

    // A verdict can arrive after the call already ended (the caller hung up, another
    // stage blocked it). Recording it is useful; acting on it is not.
    if (TERMINAL_CALL_STATUSES.has(call.final_status)) {
      return;
    }

    if (isConfidentDeepfake(verdict)) {
      this.logger.warn(
        `Deepfake detected on ${callControlId} (score ${verdict.score}, consistency ${verdict.consistency}); hanging up.`,
      );
      await this.recordBlocked(callControlId, call.call_id, call.final_status);
      await this.callControl.hangupCall(callControlId);
      return;
    }

    this.logger.log(
      `Deepfake verdict for ${callControlId}: ${verdict.result} (score ${verdict.score}, consistency ${verdict.consistency}); annotated only.`,
    );
    await this.notify(call.user_id, callControlId, call.call_id, verdict);
  }

  /** `call.deepfake_detection.error`: logged, never acted on (RF-7). */
  async handleError(callControlId: string, errorMessage: string | null): Promise<void> {
    this.logger.warn(
      `Deepfake detection failed for ${callControlId}: ${errorMessage ?? 'unknown error'}; screening continues.`,
    );
  }

  private async findCall(callControlId: string) {
    try {
      return await this.prisma.call.findUnique({
        where: { telnyx_call_control_id: callControlId },
        select: { call_id: true, user_id: true, final_status: true },
      });
    } catch (error) {
      this.logger.error(
        `Deepfake lookup failed for ${callControlId}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /**
   * Spec 005 RF-4: no analysable audio. Recorded only when the call is still open
   * and no other stage has already written a verdict.
   */
  private async applySilence(
    callControlId: string,
    callId: number,
    status: string,
  ): Promise<void> {
    if (TERMINAL_CALL_STATUSES.has(status)) {
      return;
    }

    try {
      await this.prisma.call.update({
        where: { call_id: callId },
        data: { final_status: PHANTOM_SILENCE_STATUS, ended_at: new Date(), duration_seconds: 0 },
      });
      await this.callControl.hangupCall(callControlId);
      this.logger.log(`Deepfake silence timeout on ${callControlId}; recorded as phantom silence.`);
    } catch (error) {
      this.logger.error(
        `Could not record phantom silence for ${callControlId}: ${(error as Error).message}`,
      );
    }
  }

  /** RF-9: the verdict lives beside the transcript it belongs to. */
  private async persist(callId: number, verdict: DeepfakeVerdict): Promise<void> {
    try {
      await this.prisma.screening.upsert({
        where: { call_id: callId },
        create: {
          call_id: callId,
          deepfake_result: verdict.result,
          deepfake_score: verdict.score,
          deepfake_consistency: verdict.consistency,
        },
        update: {
          deepfake_result: verdict.result,
          deepfake_score: verdict.score,
          deepfake_consistency: verdict.consistency,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Could not persist the deepfake verdict for call ${callId}: ${(error as Error).message}`,
      );
    }
  }

  /** The score is the honest source for `robocall_confidence` (AGENTS.md §5). */
  private async recordConfidence(callId: number, verdict: DeepfakeVerdict): Promise<void> {
    try {
      await this.prisma.call.update({
        where: { call_id: callId },
        data: { robocall_confidence: verdict.score },
      });
    } catch (error) {
      this.logger.warn(
        `Could not store the deepfake score for call ${callId}: ${(error as Error).message}`,
      );
    }
  }

  private async recordBlocked(
    callControlId: string,
    callId: number,
    status: string,
  ): Promise<void> {
    if (TERMINAL_CALL_STATUSES.has(status)) {
      return;
    }

    try {
      await this.prisma.call.update({
        where: { call_id: callId },
        data: { final_status: ROBOCALL_BLOCKED_STATUS, ended_at: new Date(), duration_seconds: 0 },
      });
    } catch (error) {
      this.logger.error(
        `Could not record ${ROBOCALL_BLOCKED_STATUS} for ${callControlId}: ${(error as Error).message}`,
      );
    }
  }

  /** RF-10: the offer shows the verdict as soon as it exists. */
  private async notify(
    userId: number,
    callControlId: string,
    callId: number,
    verdict: DeepfakeVerdict,
  ): Promise<void> {
    try {
      const screening = await this.prisma.screening.findUnique({
        where: { call_id: callId },
        select: { name_match: true },
      });

      const payload: ScreeningUpdatePayload = {
        type: 'screening_transcript',
        callControlId,
        nameMatch: (screening?.name_match as ScreeningUpdatePayload['nameMatch']) ?? 'UNKNOWN',
        fragments: [],
        deepfake: verdict,
      };
      await this.updates.emitScreeningUpdate(userId, payload);
    } catch (error) {
      this.logger.debug(
        `Deepfake update could not be delivered for ${callControlId}: ${(error as Error).message}`,
      );
    }
  }
}
