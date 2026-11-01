import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ApiResponse as ApiEnvelope } from '@moshimoshi/shared';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { SubmitReportDto } from './dto/submit-report.dto';
import { ReportsService } from './reports.service';

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

/**
 * Spec 023: the post-call rating endpoint.
 *
 * Scoped by the verified token: the report is stored against that account, and no
 * response ever says who else reported the number (RF-12). Each refusal maps to a
 * distinct status with a Spanish message, because the rating form shows it.
 */
@ApiTags('reports')
@ApiBearerAuth()
@Controller('reports')
@UseGuards(JwtAuthGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reporta el número de una llamada finalizada (RF-1, RF-4, RF-18)' })
  @ApiResponse({ status: 200, description: 'Reporte registrado o reemplazado.' })
  @ApiResponse({ status: 400, description: 'Categoría, llamada oculta o número no reportable.' })
  @ApiResponse({ status: 404, description: 'La llamada no existe o no pertenece al usuario.' })
  @ApiResponse({ status: 409, description: 'La llamada sigue activa o el número no es reportable.' })
  async submit(
    @Req() request: AuthenticatedRequest,
    @Body() dto: SubmitReportDto,
  ): Promise<ApiEnvelope<{ replaced: boolean }>> {
    const result = await this.reports.submit(
      request.user.user_id,
      dto.callId,
      dto.category,
      dto.comment ?? '',
    );

    if (!result.ok) {
      switch (result.reason) {
        case 'unknown_call':
          // RF-18 edge case: "a call that no longer exists" is refused as an
          // unknown call, never stored against a guessed number.
          throw new NotFoundException('La llamada no existe.');
        case 'call_not_ended':
          throw new ConflictException('Solo puedes reportar una llamada finalizada.');
        case 'anonymous':
          throw new BadRequestException('No se puede reportar un número oculto.');
        case 'whitelisted':
          throw new ConflictException('Ese número está en tu lista blanca.');
        case 'own_number':
          throw new ConflictException('No puedes reportar tu propio número.');
        case 'unknown_number':
          throw new BadRequestException('No pudimos registrar el reporte.');
      }
    }

    return {
      statusCode: 200,
      data: { replaced: result.replaced },
      message: result.replaced ? 'Reporte actualizado.' : 'Reporte registrado.',
    };
  }
}
