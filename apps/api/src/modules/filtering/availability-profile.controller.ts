import { Body, Controller, Get, HttpCode, HttpStatus, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ApiResponse as ApiEnvelope, AvailabilityProfile } from '@moshimoshi/shared';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { SetProfileDto } from './dto/set-profile.dto';
import { AvailabilityProfileService } from './services/availability-profile.service';

/** `request.user` once `JwtAuthGuard` has admitted the request. */
interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

/**
 * Spec 022 RF-1, RF-10, RF-18: the availability profile the device mirrors.
 *
 * Both routes read the user from the verified token and take no user parameter, so
 * one account can never read or change another's profile.
 */
@ApiTags('filtering')
@ApiBearerAuth()
@Controller('filtering/profile')
@UseGuards(JwtAuthGuard)
export class AvailabilityProfileController {
  constructor(private readonly profiles: AvailabilityProfileService) {}

  @Get()
  @ApiOperation({ summary: 'Perfil de disponibilidad del usuario (RF-10)' })
  @ApiResponse({ status: 200, description: 'Perfil actual.' })
  async get(@Req() request: AuthenticatedRequest): Promise<ApiEnvelope<AvailabilityProfile>> {
    const data = await this.profiles.getProfile(request.user.user_id);
    return { statusCode: 200, data, message: 'Perfil de disponibilidad.' };
  }

  @Put()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Actualiza el perfil de disponibilidad (RF-1)' })
  @ApiResponse({ status: 200, description: 'Perfil actualizado.' })
  @ApiResponse({ status: 400, description: 'Perfil no válido.' })
  async set(
    @Req() request: AuthenticatedRequest,
    @Body() dto: SetProfileDto,
  ): Promise<ApiEnvelope<AvailabilityProfile>> {
    const data = await this.profiles.setProfile(request.user.user_id, dto.profile);
    return { statusCode: 200, data, message: 'Perfil actualizado.' };
  }
}
