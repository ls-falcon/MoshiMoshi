import { Body, Controller, HttpCode, HttpStatus, Logger, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { ApiResponse } from '@moshimoshi/shared';

import { TelnyxWebhookGuard } from './guards/telnyx-webhook.guard';
import { CallEventParserService } from './services/call-event-parser.service';
import { CallStreamingService } from './services/call-streaming.service';
import { InboundCallService } from './services/inbound-call.service';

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
    private readonly callStreaming: CallStreamingService,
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

    try {
      switch (event.eventType) {
        case 'call.initiated': {
          const ingested = await this.inboundCallService.handleInitiatedCall(event);
          // Spec 005 RF-1: an ingested call is answered and streamed so the
          // post-answer silence gate can observe it. RF-11 keeps this off the
          // normative pre-answer path.
          //
          // Answering is conditional on ingestion having succeeded. A call to an
          // unassigned or suspended number was already rejected at signalling
          // (Spec 004 RF-8); answering it as well would ring a phone for a
          // destination the platform does not own.
          if (!('rejected' in ingested)) {
            await this.callStreaming.answerAndStream(event.callControlId, undefined, {
              userId: ingested.call.user_id,
              callId: ingested.call.call_id,
            });
          }
          break;
        }
        case 'call.answered':
          await this.inboundCallService.handleAnsweredCall(event);
          break;
        case 'call.hangup':
          // Released first so the silence gate sees the end of the stream and can
          // classify an early disconnect (Spec 005 RF-8).
          await this.callStreaming.endSession(event.callControlId, 'hangup');
          await this.inboundCallService.handleHangupCall(event);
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

  private ack(
    data: CallControlAcknowledgement,
    message = 'Evento recibido.',
  ): ApiResponse<CallControlAcknowledgement> {
    return { statusCode: 200, data, message };
  }
}
