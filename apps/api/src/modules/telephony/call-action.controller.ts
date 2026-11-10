import {
  BadGatewayException,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ActiveScreeningSnapshot, ApiResponse as ApiEnvelope } from '@moshimoshi/shared';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import type { AnswerActionResult } from './services/answer-offer.service';
import { AnswerOfferService } from './services/answer-offer.service';
import { AssistantScreeningService } from './services/assistant-screening.service';
import { DirectReceptionService } from './services/direct-reception.service';

/** `request.user` once `JwtAuthGuard` has admitted the request. */
interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

/** The acknowledgement returned for a settled Answer or Decline. */
export interface CallActionAcknowledgement {
  outcome: 'answered' | 'declined' | 'voicemail';
}

/**
 * Spec 009 RF-5, RF-6, RF-11, RF-17, RF-27: the Answer and Decline actions.
 *
 * A separate controller from `CallController` because only these two routes are
 * actions on a live call; keeping them apart leaves the history endpoint a pure
 * read. Both routes are guarded by `JwtAuthGuard` and derive the acting user from
 * the verified token, never from the path or body (RF-27).
 *
 * Errors are surfaced as HTTP status codes rather than a 200 envelope, so a
 * client cannot mistake a rejection for a success:
 *   - 404 the call is unknown, or belongs to another user (deliberately
 *     indistinguishable, so the route does not confirm the existence of a call
 *     the caller does not own — RF-27).
 *   - 409 the offer is already final, so a second Answer or Decline is a
 *     conflict, not a retry (RF-11).
 *   - 502 the bridge to the carrier failed; the call is not active.
 */
@ApiTags('calls')
@ApiBearerAuth()
@Controller('calls')
export class CallActionController {
  constructor(
    private readonly answerOffer: AnswerOfferService,
    private readonly directReception: DirectReceptionService,
    private readonly screening: AssistantScreeningService,
  ) {}

  /**
   * Spec 009 RF-8, Spec 018: the screening a client may have missed.
   *
   * The realtime frames are live broadcasts, so a socket that was down when the
   * offer was provisioned — or an app launched from the notification — has no way
   * to learn the name result, the reason or the real deadline. This is the catch-up
   * read: null when nothing is waiting, so the client can poll it on connect and on
   * foreground without special-casing.
   */
  @Get('screening/active')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Consulta la detección en curso (Spec 009 RF-8)' })
  @ApiResponse({ status: 200, description: 'La detección en curso, o null.' })
  async activeScreening(
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<ActiveScreeningSnapshot | null>> {
    const offer = this.answerOffer.openOfferFor(request.user.user_id);
    if (offer === null) {
      return { statusCode: 200, data: null, message: 'Sin llamada en espera.' };
    }

    const screening = this.screening.snapshotFor(offer.callControlId);
    const fragments = screening?.fragments ?? [];

    return {
      statusCode: 200,
      data: {
        callControlId: offer.callControlId,
        callerNumber: offer.originNumber,
        startedAtMs: Date.parse(offer.offeredAt),
        deadlineAtMs: Date.parse(offer.deadlineAt),
        ...(offer.nameMatch ? { nameMatch: offer.nameMatch } : {}),
        ...(offer.callerIdentity ? { callerIdentity: offer.callerIdentity } : {}),
        transcript: fragments.map((fragment) => fragment.text).join(' '),
        fragments,
      },
      message: 'Llamada en espera.',
    };
  }

  @Post(':callControlId/answer')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Contesta la llamada ofrecida y conecta al usuario (RF-5)' })
  @ApiParam({ name: 'callControlId', description: 'Identificador de la llamada de Telnyx.' })
  @ApiResponse({ status: 200, description: 'La llamada fue contestada y conectada.' })
  @ApiResponse({ status: 404, description: 'La llamada no existe o no pertenece al usuario.' })
  @ApiResponse({ status: 409, description: 'La oferta ya fue resuelta.' })
  @ApiResponse({ status: 502, description: 'No se pudo conectar la llamada.' })
  async answer(
    @Param('callControlId') callControlId: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<CallActionAcknowledgement>> {
    const result = await this.answerOffer.answer(callControlId, request.user.user_id);

    // Spec 017 RF-5: a direct-ring call has no offer, and the device's accept is
    // what answers the SIP invite. Without this the phone's Answer button would be
    // answered with a 404 for a call the user is already on.
    if (result.outcome === 'not_found') {
      const accepted = await this.directReception.acceptRinging(
        callControlId,
        request.user.user_id,
      );
      if (accepted) {
        return { statusCode: 200, data: { outcome: 'answered' }, message: 'Llamada contestada.' };
      }
    }

    return this.acknowledge(result, 'Llamada contestada.');
  }

  @Post(':callControlId/voicemail')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Envía la llamada ofrecida al buzón de voz (RF-3)' })
  @ApiParam({ name: 'callControlId', description: 'Identificador de la llamada de Telnyx.' })
  @ApiResponse({ status: 200, description: 'La llamada fue enviada al buzón.' })
  @ApiResponse({ status: 404, description: 'La llamada no existe o no pertenece al usuario.' })
  @ApiResponse({ status: 409, description: 'La oferta ya fue resuelta.' })
  async voicemail(
    @Param('callControlId') callControlId: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<CallActionAcknowledgement>> {
    const result = await this.answerOffer.sendToVoicemail(callControlId, request.user.user_id);

    return this.acknowledge(result, 'Llamada enviada al buzón.');
  }

  @Post(':callControlId/decline')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rechaza la llamada ofrecida (RF-6)' })
  @ApiParam({ name: 'callControlId', description: 'Identificador de la llamada de Telnyx.' })
  @ApiResponse({ status: 200, description: 'La llamada fue rechazada.' })
  @ApiResponse({ status: 404, description: 'La llamada no existe o no pertenece al usuario.' })
  @ApiResponse({ status: 409, description: 'La oferta ya fue resuelta.' })
  async decline(
    @Param('callControlId') callControlId: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<CallActionAcknowledgement>> {
    const result = await this.answerOffer.decline(callControlId, request.user.user_id);

    // Spec 017 RF-7: a call that was ringing directly has no offer to settle, so
    // the offer path reports it as unknown. It is still the owner's call, and a
    // decline must keep the caller connected and hand them to the mailbox rather
    // than answer 404 to a phone that is ringing.
    if (result.outcome === 'not_found') {
      const declined = await this.directReception.declineRinging(
        callControlId,
        request.user.user_id,
      );
      if (declined === 'voicemail') {
        return {
          statusCode: 200,
          data: { outcome: 'voicemail' },
          message: 'Llamada enviada al buzón.',
        };
      }
    }

    return this.acknowledge(result, 'Llamada rechazada.');
  }

  @Post(':callControlId/connect-failed')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Libera al interlocutor cuando el audio del dispositivo falla (RF-21)' })
  @ApiParam({ name: 'callControlId', description: 'Identificador de la llamada de Telnyx.' })
  @ApiResponse({ status: 200, description: 'Se disculpó y se liberó la llamada.' })
  @ApiResponse({ status: 404, description: 'La llamada no existe o no pertenece al usuario.' })
  @ApiResponse({ status: 409, description: 'La oferta ya fue resuelta.' })
  async connectFailed(
    @Param('callControlId') callControlId: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<CallActionAcknowledgement>> {
    const result = await this.answerOffer.connectFailed(
      callControlId,
      request.user.user_id,
    );

    if (result.outcome === 'not_found') {
      throw new NotFoundException('La llamada no existe o no está disponible.');
    }
    if (result.outcome === 'already_final') {
      throw new ConflictException('La llamada ya fue resuelta.');
    }

    return {
      statusCode: 200,
      data: { outcome: 'declined' },
      message: 'No se pudo conectar la llamada.',
    };
  }

  private acknowledge(
    result: AnswerActionResult,
    message: string,
  ): ApiEnvelope<CallActionAcknowledgement> {
    switch (result.outcome) {
      case 'answered':
      case 'declined':
      case 'voicemail':
        return { statusCode: 200, data: { outcome: result.outcome }, message };
      case 'not_found':
        throw new NotFoundException('La llamada no existe o no está disponible.');
      case 'already_final':
        throw new ConflictException('La llamada ya fue resuelta.');
      case 'bridge_failed':
        throw new BadGatewayException('No se pudo conectar la llamada.');
    }
  }
}
