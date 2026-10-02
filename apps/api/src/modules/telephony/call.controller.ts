import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ApiResponse as ApiEnvelope, CallHistoryItem } from '@moshimoshi/shared';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { CallHistoryService } from './services/call-history.service';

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
  constructor(private readonly callHistoryService: CallHistoryService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Lista el historial de llamadas del usuario autenticado (RF-12)' })
  @ApiResponse({ status: 200, description: 'Historial de llamadas obtenido.' })
  @ApiResponse({ status: 401, description: 'Token de acceso ausente o inválido.' })
  async list(
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<CallHistoryItem[]>> {
    const calls = await this.callHistoryService.listForUser(request.user.user_id);

    return {
      statusCode: 200,
      data: calls,
      message: 'Historial de llamadas obtenido correctamente.',
    };
  }
}
