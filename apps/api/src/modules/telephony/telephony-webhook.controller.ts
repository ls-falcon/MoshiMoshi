import { Body, Controller, HttpCode, HttpStatus, Logger, Post, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import type { ApiResponse } from '@moshimoshi/shared';

import { SignalingPrefixFilterService } from '../filtering/services/signaling-prefix-filter.service';
import { PersonalListSignalingFilterService } from '../filtering/services/personal-list-signaling-filter.service';
import { TemporaryExceptionService } from '../filtering/services/temporary-exception.service';
import { AvailabilityProfileService } from '../filtering/services/availability-profile.service';
import { TelnyxWebhookGuard } from './guards/telnyx-webhook.guard';
import { AnswerOfferService } from './services/answer-offer.service';
import { AssistantScreeningService } from './services/assistant-screening.service';
import { CallComfortAudioService } from './services/call-comfort-audio.service';
import { CallEventParserService } from './services/call-event-parser.service';
import { DeepfakeScreeningService } from './services/deepfake-screening.service';
import { ScreeningSpeechService } from './services/screening-speech.service';
import { DeviceSipBridgeService } from './services/device-sip-bridge.service';
import { DirectReceptionService } from './services/direct-reception.service';
import { InboundCallService } from './services/inbound-call.service';
import { TelnyxCallControlService } from './services/telnyx-call-control.service';
import { VoicemailService } from './services/voicemail.service';

export interface CallControlAcknowledgement {
  received: boolean;
  outcome: 'processed' | 'ignored' | 'error';
}

/**
 * Spec 004 RF-3, RF-6, RF-7, RF-14, RF-16.
 *
 * A single Telnyx Call Control sink. It is protected by {@link TelnyxWebhookGuard}
 * (RF-16), dispatches by event type, and always answers HTTP 200 once the
 * signature is valid: a non-2xx would make Telnyx retry, and a malformed or
 * unsupported event must not become a retry storm. Ingestion is awaited so the
 * record is persisted before the acknowledgement, which keeps the observed
 * round trip inside the 300ms budget (RF-14).
 */
@ApiExcludeController()
@Controller('webhooks/telnyx')
export class TelephonyWebhookController {
  private readonly logger = new Logger(TelephonyWebhookController.name);

  constructor(
    private readonly parser: CallEventParserService,
    private readonly inboundCallService: InboundCallService,
    private readonly prefixFilter: SignalingPrefixFilterService,
    private readonly personalListFilter: PersonalListSignalingFilterService,
    private readonly exceptions: TemporaryExceptionService,
    private readonly profiles: AvailabilityProfileService,
    private readonly callControl: TelnyxCallControlService,
    private readonly comfortAudio: CallComfortAudioService,
    private readonly answerOffer: AnswerOfferService,
    private readonly assistantScreening: AssistantScreeningService,
    private readonly deepfake: DeepfakeScreeningService,
    private readonly speech: ScreeningSpeechService,
    private readonly voicemail: VoicemailService,
    private readonly deviceSipBridge: DeviceSipBridgeService,
    private readonly directReception: DirectReceptionService,
    private readonly config: ConfigService,
  ) {}

  @Post('call-control')
  @UseGuards(TelnyxWebhookGuard)
  @HttpCode(HttpStatus.OK)
  async handleCallControl(
    @Body() body: unknown,
  ): Promise<ApiResponse<CallControlAcknowledgement>> {
    const event = this.parser.parse(body);

    if (!event.supported || !event.callControlId) {
      return this.ack({ received: true, outcome: 'ignored' });
    }

    // Spec 014: when a webhook URL is required on the credential connection, the
    // device's own parked leg reports its `call.initiated` here. Ingesting it
    // would find no recipient for the bridge address and issue `reject` on the
    // app's own leg before the bridge can join it. Acknowledged so Telnyx does
    // not retry; a payload with no direction still takes the normal path.

    // Only `call.initiated` for non-inbound legs is dangerous (it leads to
    // `answer` on an outbound leg -> 422). `call.answered`/`call.hangup` for the
    // device leg must still reach the bridge handlers below.
    if (event.eventType === 'call.initiated') {
      // Only an explicitly outbound leg is dropped here. A payload without a
      // direction still takes the normal path (Spec 004 compatibility); the
      // device leg is caught by its ownership/dial guards below.
      if (event.direction === 'outgoing') {
        return this.ack({ received: true, outcome: 'ignored' });
      }

      // Defence in depth for a device leg Telnyx reports as inbound.
      if (this.deviceSipBridge.ownsDeviceLeg(event.callControlId)) {
        return this.ack({ received: true, outcome: 'ignored' });
      }

      // Race mitigation: while (or shortly after) a device leg is being dialled,
      // any call.initiated webhook is the device leg.
      if (
        this.deviceSipBridge.isDialInProgress() ||
        this.deviceSipBridge.wasRecentlyDialing()
      ) {
        return this.ack({ received: true, outcome: 'ignored' });
      }
    }

    try {
      switch (event.eventType) {
        case 'call.initiated': {
          const ingested = await this.inboundCallService.handleInitiatedCall(event);

          // Spec 004 RF-8: an unassigned or suspended destination was already
          // rejected at signalling. Answering it as well would ring a phone for a
          // destination the platform does not own.
          if ('rejected' in ingested) {
            break;
          }

          // Spec 015 RF-14 through RF-18: the personal allow/block lists run
          // before the prefix filter and outrank every adaptive rule. An
          // allowlist entry routes to the direct-ring path and skips screening;
          // a blocklist entry is rejected at signalling without reaching the
          // handset.
          //
          // Testing bypass: set DISABLE_PERSONAL_LISTS=true to skip both lists so
          // every call follows the normal screening path.
          // Local development aid, documented in .env.example: true skips both
          // lists so another feature can be tested in isolation. It disables a
          // security control, so a deployed environment must leave it false.
          const listsDisabled =
            (this.config.get<string>('DISABLE_PERSONAL_LISTS') ?? '').toLowerCase() === 'true';

          const listDecision = listsDisabled
            ? { verdict: null as 'ALLOW' | 'BLOCK' | null }
            : await this.personalListFilter.evaluate(
                ingested.call.user_id,
                event.originNumber,
              );

          if (listDecision.verdict === 'BLOCK') {
            // Spec 015 RF-15: the refusal is a called-party answer, not a routing
            // failure. `CALL_REJECTED` maps to SIP 403, which wholesale carriers
            // treat as "this route failed" and re-present the call over the next
            // one (nine legs observed for a single dial); `USER_BUSY` maps to 486,
            // which is the same "busy" the caller already hears and ends the hunt.
            await this.callControl.rejectCall(event.callControlId, 'USER_BUSY');
            await this.personalListFilter.record(ingested.call.call_id, listDecision);
            break;
          }

          if (listDecision.verdict === 'ALLOW') {
            // Spec 017 RF-1, RF-4: a whitelisted call rings the device directly.
            // The caller is answered and hears ringback while the cloud places the
            // device leg; the user's native accept is the consent, and the bridge
            // happens on that leg's `call.answered` webhook.
            const answered = await this.callControl.answerCall(event.callControlId);
            if (!answered) {
              break;
            }
            await this.comfortAudio.playRingbackTone(event.callControlId);
            // Fire-and-forget: the carrier's webhook cannot wait 30 seconds for a
            // ring. Every failure path inside resolves to the mailbox (RF-12).
            void this.directReception.start(
              event.callControlId,
              ingested.call.user_id,
              ingested.call.call_id,
            );
            break;
          }

          // Spec 020 RF-3, RF-4, RF-6: a temporary exception reads once here, before
          // the prefix filter and before the assistant. The whitelist and blacklist
          // above already ran, so their precedence is unchanged (RF-5, RF-7): a
          // blacklisted number was rejected and never reaches this point.
          //
          // The lookup is one indexed read on the unique `user_id`, so the 300 ms
          // normative budget (AGENTS.md §8) is unaffected. It fails open: a lookup
          // error returns null and the call follows the normal path.
          const exceptionMode = await this.exceptions.activeMode(ingested.call.user_id);

          if (exceptionMode === 'DIRECT_RING') {
            // RF-3: ring the device without starting the assistant. Same direct
            // reception path as a whitelisted call, so the ring, the bridge and the
            // mailbox fallback behave identically.
            const answered = await this.callControl.answerCall(event.callControlId);
            if (!answered) {
              break;
            }
            await this.comfortAudio.playRingbackTone(event.callControlId);
            void this.directReception.start(
              event.callControlId,
              ingested.call.user_id,
              ingested.call.call_id,
            );
            this.logger.log(`Exception DIRECT_RING for ${event.callControlId}.`);
            break;
          }

          // Spec 007 RF-9, RF-10: the normative pre-answer decision. This runs
          // before answering and before media streaming, inside the 300 ms budget
          // of AGENTS.md §8, so a blocked range never reaches the handset.
          //
          // The filter decides and the transport acts: it holds no Telnyx client,
          // which is what lets TelephonyModule import FilteringModule without an
          // import cycle.
          //
          // Spec 020 RF-6: an active exception bypasses blocked prefixes for
          // unknown numbers, which is the whole point of "I am expecting a call".
          if (exceptionMode === null) {
            const decision = await this.prefixFilter.evaluate(
              ingested.call.user_id,
              event.originNumber,
            );

            if (decision.blocked) {
              // Spec 007 RF-9: same refusal shape as the personal blacklist, for
              // the same reason — a 403 invites a carrier to re-route the call.
              await this.callControl.rejectCall(event.callControlId, 'USER_BUSY');
              await this.prefixFilter.record(ingested.call.call_id, decision);
              break;
            }
          }

          // Spec 020 RF-4: basic screening runs the assistant but never blocks; the
          // user still decides. Since Specs 005/006 were superseded the assistant is
          // unconditional, so there is no "without the assistant" path to fall back
          // to here.
          if (exceptionMode === 'BASIC_SCREENING') {
            const answered = await this.callControl.answerCall(event.callControlId, {
              deepfakeDetection: this.deepfakeEnabled(),
            });
            if (!answered) {
              break;
            }
            await this.assistantScreening.start(
              event.callControlId,
              ingested.call.user_id,
              ingested.call.call_id,
            );
            this.logger.log(`Exception BASIC_SCREENING for ${event.callControlId}.`);
            break;
          }

          // Spec 022 RF-5, RF-6: STRICT hands every unknown call to the mailbox
          // without the assistant, without an offer and without detection. It runs
          // after the exception branches, so an active window still wins (RF-14).
          const profile = await this.profiles.getProfile(ingested.call.user_id);
          if (profile === 'STRICT') {
            const answered = await this.callControl.answerCall(event.callControlId);
            if (!answered) {
              break;
            }
            await this.voicemail.start(
              event.callControlId,
              ingested.call.user_id,
              ingested.call.call_id,
            );
            this.logger.log(`STRICT profile for ${event.callControlId}: caller in the mailbox.`);
            break;
          }

          // Spec 018: the assistant answers first, asks the recipient's name,
          // and only then notifies the user. Specs 005/006 moved silence and
          // synthetic-voice handling onto this path, so it is unconditional: there is
          // no audio pipeline left that could screen the call instead.
          //
          // Spec 006 RF-1: the carrier's deepfake classification is requested on this
          // answer only  - Enever for whitelisted or `DIRECT_RING` calls, which are not
          // screened at all.
          const answered = await this.callControl.answerCall(event.callControlId, {
            deepfakeDetection: this.deepfakeEnabled(),
          });
          if (!answered) {
            break;
          }
          await this.assistantScreening.start(
            event.callControlId,
            ingested.call.user_id,
            ingested.call.call_id,
          );
          break;
        }
        case 'call.speak.ended':
          // Spec 021 (diagnostic): the carrier echoes the command's client_state
          // on the event, and the events carry no per-utterance id, so this is the
          // only field that can tell an interrupted prompt apart from the phrase
          // that replaced it. Nothing branches on it yet: the first interrupted
          // live call decides how the correlation is fixed.
          //
          // `id` distinguishes a retried delivery (same id) from two real events
          // (different ids), which is the other half of that decision.
          this.logger.log(
            `call.speak.ended ${event.callControlId} id=${event.eventId ?? 'none'} at=${event.startedAt.toISOString()} state=${JSON.stringify(
              event.clientState ?? null,
            )} status=${event.speakStatus ?? 'unknown'}`,
          );
          // Spec 019 RF-5: the mailbox greeting ended, so recording can start.
          if (await this.voicemail.handleSpeakEnded(event.callControlId)) {
            break;
          }
          // Spec 021 RF-6, RF-7: an injected phrase ended; resume or hand over.
          if (await this.speech.handleSpeakEnded(event.callControlId, event.eventId)) {
            break;
          }
          // Spec 018: the assistant's prompt finished; open its answer window.
          await this.assistantScreening.handleSpeakEnded(event.callControlId);
          break;
        case 'call.transcription':
          // Spec 018: a live transcript fragment arrived.
          this.logger.log(
            `call.transcription for ${event.callControlId}: "${event.transcription?.text ?? ''}" final=${event.transcription?.isFinal ?? false}`,
          );
          // Spec 019: a mailbox call owns its own transcript.
          if (this.voicemail.isActive(event.callControlId)) {
            await this.voicemail.handleTranscription(
              event.callControlId,
              event.transcription?.text ?? '',
            );
            break;
          }
          if (this.assistantScreening.hasSession(event.callControlId)) {
            await this.assistantScreening.handleTranscription(
              event.callControlId,
              event.transcription?.text ?? '',
              event.transcription?.isFinal ?? false,
            );
            break;
          }
          // The mailbox row can outlive its in-memory session. Telnyx may deliver
          // a final transcription webhook after the hangup event persisted it.
          await this.voicemail.handleLateTranscription(
            event.callControlId,
            event.transcription?.text ?? '',
          );
          break;
        case 'call.recording.saved':
          // Spec 019: the provider stored the mailbox audio.
          await this.voicemail.handleRecordingSaved(
            event.callControlId,
            event.recording?.recordingId ?? null,
            event.recording?.recordingUrl ?? null,
            event.recording?.durationSeconds ?? 0,
          );
          break;
        case 'call.deepfake_detection.result':
          // Spec 006: the carrier classified the caller's voice.
          await this.deepfake.handleResult(event.callControlId, event.deepfake ?? {
            result: null,
            score: null,
            consistency: null,
            errorMessage: null,
          });
          break;
        case 'call.deepfake_detection.error':
          // Spec 006 RF-7: a detection failure never ends the call.
          await this.deepfake.handleError(
            event.callControlId,
            event.deepfake?.errorMessage ?? null,
          );
          break;
        case 'call.answered':
          // Spec 014: a leg the backend dialled for the device has no `Call`
          // row, so the generic ingestion cannot know it. When the bridge is
          // waiting on this leg, feed it there and skip the generic handler.
          if (await this.deviceSipBridge.notifyDeviceLegAnswered(event.callControlId)) {
            break;
          }
          await this.inboundCallService.handleAnsweredCall(event);
          break;
        case 'call.hangup':
          // Spec 017: a mailbox call persists its recording and transcript.
          await this.voicemail.handleHangup(event.callControlId);
          // Spec 018: release the assistant session and its timers.
          await this.assistantScreening.handleHangup(event.callControlId);
          // Spec 017 RF-14: the caller gave up while the device was still ringing,
          // so the dialled leg must stop ringing too.
          await this.deviceSipBridge.endRingingDeviceLeg(event.callControlId);
          this.directReception.forget(event.callControlId);
          // Spec 014: same ownership rule for the dialled leg's own hangup  - Ethe
          // bridge ends the caller's leg and the generic handler records that one.
          if (await this.deviceSipBridge.notifyDeviceLegHangup(event.callControlId)) {
            break;
          }
          // Spec 009 RF-12: a caller who drops while the offer is open withdraws
          // it before the generic hangup can label the call COMPLETED. Ordering is
          // load-bearing: this writes CALLER_HANGUP (a terminal verdict), and the
          // generic handler below then leaves it untouched.
          await this.answerOffer.handleCallerHangup(event.callControlId);
          await this.inboundCallService.handleHangupCall(event);

          // Spec 009 RF-7, RF-28: the tone must never outlive the call. Idempotent,
          // so it is harmless on the paths that already stopped it.
          await this.comfortAudio.stopRingback(event.callControlId);
          break;
        default:
          return this.ack({ received: true, outcome: 'ignored' });
      }
    } catch (error) {
      // The event is acknowledged even when ingestion fails, so Telnyx does not
      // retry forever. The diagnostic stays server-side (RF-17).
      this.logger.error(
        `Failed to ingest ${event.eventType} for ${event.callControlId}: ${(error as Error).message}`,
      );
      return this.ack({ received: true, outcome: 'error' }, 'No se pudo procesar el evento.');
    }

    return this.ack({ received: true, outcome: 'processed' });
  }

  /** Spec 018: assistant screening replaces the acoustic hand-off when enabled. */
  private deepfakeEnabled(): boolean {
    // Spec 006: on unless explicitly disabled, so a deployment gets the protection
    // without remembering an opt-in. Tests force it off for deterministic payloads.
    return (this.config.get<string>('TELNYX_DEEPFAKE_DETECTION') ?? 'true').toLowerCase() !== 'false';
  }

  private ack(
    data: CallControlAcknowledgement,
    message = 'Evento recibido.',
  ): ApiResponse<CallControlAcknowledgement> {
    return { statusCode: 200, data, message };
  }
}
