import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ApiResponse as ApiEnvelope, TemporaryExceptionStatus } from '@moshimoshi/shared';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ActivateExceptionDto } from './dto/activate-exception.dto';
import { TemporaryExceptionService } from './services/temporary-exception.service';

/** `request.user` once `JwtAuthGuard` has admitted the request. */
interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

/**
 * Spec 020 RF-1, RF-11, RF-13, RF-16: the temporary exception the device mirrors.
 *
 * Every route reads the user from the verified token and takes **no** user
 * parameter, so no request-controlled input can reach another account's window.
 * The device owns the countdown; these routes carry the cloud copy so routing to
 * the Telnyx virtual number relaxes too.
 */
@ApiTags('filtering')
@ApiBearerAuth()
@Controller('filtering/exception')
@UseGuards(JwtAuthGuard)
export class TemporaryExceptionController {
  constructor(private readonly exceptions: TemporaryExceptionService) {}

  @Get()
  @ApiOperation({ summary: 'Estado de la excepción temporal del usuario (RF-13)' })
  @ApiResponse({ status: 200, description: 'Estado de la excepción.' })
  async status(
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<TemporaryExceptionStatus>> {
    const data = await this.exceptions.getStatus(request.user.user_id);
    return { statusCode: 200, data, message: 'Estado de la excepción.' };
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Activa la excepción temporal (RF-1, RF-2)' })
  @ApiResponse({ status: 200, description: 'Excepción activada.' })
  async activate(
    @Req() request: AuthenticatedRequest,
    @Body() dto: ActivateExceptionDto,
  ): Promise<ApiEnvelope<TemporaryExceptionStatus>> {
    const data = await this.exceptions.activate(
      request.user.user_id,
      dto.mode,
      dto.durationMinutes,
      new Date(),
      dto.expiresAt === undefined ? undefined : new Date(dto.expiresAt),
    );
    return { statusCode: 200, data, message: 'Excepción activada.' };
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancela la excepción y restaura la configuración (RF-11)' })
  @ApiResponse({ status: 200, description: 'Excepción cancelada.' })
  async cancel(
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<TemporaryExceptionStatus>> {
    const data = await this.exceptions.cancel(request.user.user_id);
    return { statusCode: 200, data, message: 'Excepción cancelada.' };
  }
}
