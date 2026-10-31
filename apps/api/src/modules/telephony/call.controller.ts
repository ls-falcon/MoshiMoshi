import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CALL_HISTORY_CATEGORIES } from '@moshimoshi/shared';
import type {
  ApiResponse as ApiEnvelope,
  CallDetail,
  CallHistoryCategory,
  CallHistoryItem,
} from '@moshimoshi/shared';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { CallHistoryService } from './services/call-history.service';
import { DirectReceptionService } from './services/direct-reception.service';
import type { RingingDirectCall } from './services/direct-reception.service';

/** `request.user` once `JwtAuthGuard` has admitted the request. */
interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

/**
 * Spec 004 RF-12, RF-13, RF-15, RF-17.
 *
 * The list is scoped strictly to the subject of the verified token. No query
 * parameter participates in the filter, so a `?userId=` someone else appends is
 * simply ignored and cannot widen the result set (RF-15).
 */
@ApiTags('calls')
@ApiBearerAuth()
@Controller('calls')
export class CallController {
  constructor(
    private readonly callHistoryService: CallHistoryService,
    private readonly directReception: DirectReceptionService,
  ) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Lista el historial de llamadas del usuario autenticado (RF-12)' })
  @ApiResponse({ status: 200, description: 'Historial de llamadas obtenido.' })
  @ApiResponse({ status: 401, description: 'Token de acceso ausente o inválido.' })
  async list(
    @Req() request: AuthenticatedRequest,
    @Query('category') category?: CallHistoryCategory,
    @Query('q') q?: string,
  ): Promise<ApiEnvelope<CallHistoryItem[]>> {
    const calls = await this.callHistoryService.listForUser(request.user.user_id, {
      category: CALL_HISTORY_CATEGORIES.includes(category as CallHistoryCategory)
        ? (category as CallHistoryCategory)
        : 'all',
      q,
    });

    return {
      statusCode: 200,
      data: calls,
      message: 'Historial de llamadas obtenido correctamente.',
    };
  }

  /**
   * Spec 004 RF-23: one call with its transcripts.
   *
   * Scoped by the token subject; another account's id is a 404, never a 403, so the
   * response cannot confirm that someone else's call exists.
   */
  @Get(':id')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Detalle de una llamada con sus transcripciones (RF-23)' })
  @ApiResponse({ status: 200, description: 'Detalle de la llamada.' })
  @ApiResponse({ status: 404, description: 'La llamada no existe o no pertenece al usuario.' })
  async detail(
    @Param('id', ParseIntPipe) id: number,
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<CallDetail>> {
    const data = await this.callHistoryService.detailForUser(request.user.user_id, id);
    if (data === null) {
      throw new NotFoundException('La llamada no existe.');
    }
    return { statusCode: 200, data, message: 'Detalle de la llamada.' };
  }

  /**
   * Spec 017 RF-2, RF-18: the caller behind a leg the device is being rung on.
   *
   * The SIP invite carries only the device leg id, and its remote number is the
   * user's own virtual number, so the number shown on the native screen has to come
   * from here. Keyed by the token subject: a leg belonging to another account is a
   * 404, never a 403.
   */
  @Get('ringing/:deviceLegId')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Datos del llamante de una llamada directa en timbrado (RF-2)' })
  @ApiResponse({ status: 200, description: 'Llamada en timbrado.' })
  @ApiResponse({ status: 404, description: 'No hay una llamada en timbrado para ese identificador.' })
  async ringing(
    @Param('deviceLegId') deviceLegId: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<RingingDirectCall>> {
    const data = await this.directReception.ringingCall(deviceLegId, request.user.user_id);
    if (data === null) {
      throw new NotFoundException('No hay una llamada en timbrado para ese identificador.');
    }

    return { statusCode: 200, data, message: 'Llamada en timbrado.' };
  }
}
