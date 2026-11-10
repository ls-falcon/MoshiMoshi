import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Req,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ApiResponse as ApiEnvelope } from '@moshimoshi/shared';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { SpeakDto } from './dto/speak.dto';
import { ScreeningSpeechService } from './services/screening-speech.service';

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

/**
 * Spec 021: the phrase the user makes the assistant say during screening.
 *
 * Scoped by the verified token and the call id, so one account cannot speak into
 * another's call. Each refusal maps to a distinct status so the screen can explain
 * itself: unknown call, no longer screening, invalid text, or the carrier refusing
 * the synthesis.
 */
@ApiTags('calls')
@ApiBearerAuth()
@Controller('calls')
@UseGuards(JwtAuthGuard)
export class ScreeningSpeechController {
  constructor(private readonly speech: ScreeningSpeechService) {}

  @Post(':callControlId/speak')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'El asistente dice una frase al interlocutor (RF-3, RF-4)' })
  @ApiParam({ name: 'callControlId', description: 'Identificador de la llamada de Telnyx.' })
  @ApiResponse({ status: 200, description: 'Frase sintetizada.' })
  @ApiResponse({ status: 404, description: 'La llamada no existe o no pertenece al usuario.' })
  @ApiResponse({ status: 409, description: 'La llamada ya no está en screening.' })
  @ApiResponse({ status: 422, description: 'Texto no válido o síntesis rechazada.' })
  async speak(
    @Param('callControlId') callControlId: string,
    @Req() request: AuthenticatedRequest,
    @Body() dto: SpeakDto,
  ): Promise<ApiEnvelope<{ spoken: string }>> {
    const result = await this.speech.speak(callControlId, request.user.user_id, {
      quickReplyId: dto.quickReplyId,
      text: dto.text,
    });

    if (!result.ok) {
      switch (result.reason) {
        case 'not_found':
          throw new NotFoundException('La llamada no existe o no está en screening.');
        case 'not_screening':
          throw new ConflictException('La llamada ya no está en screening.');
        case 'name_stage':
          throw new ConflictException('Espera a que termine la pregunta del nombre.');
        case 'awaiting_reply':
          throw new ConflictException(
            'Espera la respuesta del llamante antes de enviar otra frase.',
          );
        case 'invalid_text':
          throw new BadRequestException('El texto no es válido.');
        case 'synthesis_failed':
          throw new UnprocessableEntityException('No pudimos reproducir la frase.');
      }
    }

    return { statusCode: 200, data: { spoken: result.spoken }, message: 'Frase enviada.' };
  }
}
