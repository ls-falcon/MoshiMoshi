import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ApiResponse as ApiEnvelope, VoicemailSummary } from '@moshimoshi/shared';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { VoicemailService } from './services/voicemail.service';

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

/**
 * Spec 019: the owner's voicemail inbox, audio retrieval and download
 * confirmation. Every route is scoped by the verified token, never by a path
 * user id.
 */
@ApiTags('voicemails')
@ApiBearerAuth()
@Controller('voicemails')
export class VoicemailController {
  constructor(private readonly voicemails: VoicemailService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Lista los mensajes de voz del usuario (RF-14)' })
  async list(@Req() request: AuthenticatedRequest): Promise<ApiEnvelope<VoicemailSummary[]>> {
    const data = await this.voicemails.listForUser(request.user.user_id);
    return { statusCode: 200, data, message: 'Mensajes de voz.' };
  }

  @Get(':id/audio')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'URL de audio del mensaje para el dueño (RF-9)' })
  async audio(
    @Param('id', ParseIntPipe) id: number,
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<{ url: string }>> {
    const row = await this.voicemails.getForUser(id, request.user.user_id);
    if (!row) {
      throw new NotFoundException('El mensaje no existe.');
    }
    if (!row.recording_url) {
      throw new NotFoundException('El audio ya no está disponible.');
    }
    return { statusCode: 200, data: { url: row.recording_url }, message: 'Audio.' };
  }

  @Post(':id/read')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Marca el mensaje como leído (RF-7)' })
  @ApiResponse({ status: 200, description: 'Mensaje marcado como leído.' })
  @ApiResponse({ status: 404, description: 'El mensaje no existe o no pertenece al usuario.' })
  async read(
    @Param('id', ParseIntPipe) id: number,
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<null>> {
    const ok = await this.voicemails.markRead(id, request.user.user_id);
    if (!ok) {
      throw new NotFoundException('El mensaje no existe.');
    }
    return { statusCode: 200, data: null, message: 'Mensaje marcado como leído.' };
  }

  @Post(':id/downloaded')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirma la descarga y elimina la copia en la nube (RF-10)' })
  async downloaded(
    @Param('id', ParseIntPipe) id: number,
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<null>> {
    const ok = await this.voicemails.confirmDownload(id, request.user.user_id);
    if (!ok) {
      throw new NotFoundException('El mensaje no existe.');
    }
    return { statusCode: 200, data: null, message: 'Descarga confirmada.' };
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Elimina el audio local y la transcripción (RF-16)' })
  async remove(
    @Param('id', ParseIntPipe) id: number,
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<null>> {
    const ok = await this.voicemails.deleteForUser(id, request.user.user_id);
    if (!ok) {
      throw new NotFoundException('El mensaje no existe.');
    }
    return { statusCode: 200, data: null, message: 'Mensaje eliminado.' };
  }
}
