import {
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ApiResponse as ApiEnvelope, EphemeralTelephonyToken } from '@moshimoshi/shared';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { TelephonyService } from './services/telephony.service';

/** `request.user` once `JwtAuthGuard` has admitted the request (RF-4). */
interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

/**
 * Spec 003 RF-1, RF-4, RF-5, RF-6, RF-11, RF-14.
 *
 * Transport note (RF-11): TLS 1.3 is terminated by the AWS ALB in staging and
 * production, so this controller never serves plain HTTP there and no code
 * downgrades the scheme.
 */
@ApiTags('telephony')
@ApiBearerAuth()
@Controller('telephony')
export class TelephonyController {
  constructor(private readonly telephonyService: TelephonyService) {}

  @Post('tokens')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Emite una credencial de telefonía efímera (RF-1)',
  })
  @ApiResponse({ status: 201, description: 'Credencial efímera emitida.' })
  @ApiResponse({ status: 401, description: 'Token de acceso ausente o inválido.' })
  @ApiResponse({ status: 403, description: 'Cuenta inactiva o no verificada.' })
  @ApiResponse({ status: 429, description: 'Se excedió el límite de solicitudes.' })
  @ApiResponse({ status: 503, description: 'La telefonía no está disponible.' })
  async createToken(
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<EphemeralTelephonyToken>> {
    // The subject comes from the verified token, never from the request body, so
    // a caller can only ever obtain a credential scoped to their own account.
    return this.telephonyService.issueEphemeralToken(request.user.user_id);
  }
}
