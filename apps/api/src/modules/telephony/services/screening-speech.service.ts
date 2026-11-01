import { Injectable, Logger } from '@nestjs/common';
import { findQuickReply, sanitizeSpeechText, SPEECH_MAX_LENGTH } from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';
import { AnswerOfferService } from './answer-offer.service';
import { AssistantScreeningService } from './assistant-screening.service';
import { TelnyxCallControlService } from './telnyx-call-control.service';
import { VoicemailService } from './voicemail.service';

/** Why a submission was refused, mapped to HTTP by the controller. */
export type SpeakFailure = 'not_found' | 'not_screening' | 'invalid_text' | 'synthesis_failed';

export type SpeakResult = { ok: true; spoken: string } | { ok: false; reason: SpeakFailure };

interface PendingPhrase {
  userId: number;
  callId: number;
  terminal: boolean;
}

/**
 * Spec 021: the user's phrase, spoken through the assistant during screening.
 *
 * ## Interruption is the whole point
 *
 * The assistant is usually mid-question when the user taps. RF-5 requires the
 * current utterance to stop before the phrase plays, so this service always issues
 * a stop first and accepts the small cost of a silent gap over two voices talking
 * at once.
 *
 * ## What happens when the phrase ends
 *
 * The carrier reports `call.speak.ended`, the same event the assistant uses for its
 * own prompts. A terminal phrase hands the call to the mailbox; an informational one
 * makes the assistant repeat the question it was asking, so the caller is never left
 * without context. That is why the pending phrase is remembered here rather than in
 * the UI.
 */
@Injectable()
export class ScreeningSpeechService {
  private readonly logger = new Logger(ScreeningSpeechService.name);
  private readonly pending = new Map<string, PendingPhrase>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly callControl: TelnyxCallControlService,
    private readonly assistant: AssistantScreeningService,
    private readonly voicemail: VoicemailService,
    private readonly answerOffer: AnswerOfferService,
  ) {}

  async speak(
    callControlId: string,
    userId: number,
    input: { quickReplyId?: string; text?: string },
  ): Promise<SpeakResult> {
    const phrase = this.resolvePhrase(input);
    if (phrase === null) {
      return { ok: false, reason: 'invalid_text' };
    }

    const call = await this.findOwnedCall(callControlId, userId);
    if (!call) {
      return { ok: false, reason: 'not_found' };
    }
    if (!this.assistant.hasSession(callControlId)) {
      return { ok: false, reason: 'not_screening' };
    }

    // RF-5: interrupt the assistant and speak in one command. A separate stop would
    // emit an extra `call.speak.ended` that this service would read as the end of
    // the injected phrase.
    const spoken = await this.callControl.speak(callControlId, phrase.text, {
      stopCurrent: true,
    });
    if (!spoken) {
      this.logger.warn(`The carrier refused the injected phrase for ${callControlId}.`);
      return { ok: false, reason: 'synthesis_failed' };
    }

    // RF-9: a newer phrase replaces whatever was waiting to be handled.
    this.pending.set(callControlId, {
      userId,
      callId: call.call_id,
      terminal: phrase.terminal,
    });
    this.logger.log(
      `Injected a phrase for ${callControlId} (${phrase.terminal ? 'terminal' : 'informational'}).`,
    );
    return { ok: true, spoken: phrase.text };
  }

  /**
   * `call.speak.ended` for an injected phrase.
   *
   * @returns true when the event belonged to an injection and was consumed.
   */
  async handleSpeakEnded(callControlId: string): Promise<boolean> {
    const pending = this.pending.get(callControlId);
    if (!pending) {
      return false;
    }
    this.pending.delete(callControlId);

    if (pending.terminal) {
      // RF-7: "Llame más tarde" ends the conversation, so the mailbox takes over.
      try {
        await this.voicemail.start(callControlId, pending.userId, pending.callId);
        // The mailbox owns the call now: release the assistant timers and close
        // the offer, so an Answer cannot bridge into the recording.
        await this.assistant.release(callControlId);
        await this.answerOffer.withdrawForMailbox(callControlId);
      } catch (error) {
        this.logger.warn(
          `Terminal phrase mailbox handoff failed for ${callControlId}: ${
            (error as Error).message
          }`,
        );
      }
      return true;
    }

    // RF-6: repeat the interrupted question rather than leave dead air.
    await this.assistant.resumePrompt(callControlId).catch(() => false);
    return true;
  }

  /**
   * RF-11, RF-12: the phrase to speak, with the catalogue taking precedence.
   *
   * A quick-reply id that is not in the catalogue is treated as invalid text rather
   * than ignored, so a stale client cannot silently say nothing.
   */
  private resolvePhrase(input: { quickReplyId?: string; text?: string }): {
    text: string;
    terminal: boolean;
  } | null {
    if (input.quickReplyId !== undefined) {
      const reply = findQuickReply(input.quickReplyId);
      return reply === null ? null : { text: reply.text, terminal: reply.terminal };
    }

    if (input.text === undefined) {
      return null;
    }
    const text = sanitizeSpeechText(input.text);
    if (text.length === 0 || text.length > SPEECH_MAX_LENGTH) {
      return null;
    }
    return { text, terminal: false };
  }

  private async findOwnedCall(callControlId: string, userId: number) {
    try {
      return await this.prisma.call.findFirst({
        where: { telnyx_call_control_id: callControlId, user_id: userId },
        select: { call_id: true },
      });
    } catch (error) {
      this.logger.error(
        `Speech lookup failed for ${callControlId}: ${(error as Error).message}`,
      );
      return null;
    }
  }
}
