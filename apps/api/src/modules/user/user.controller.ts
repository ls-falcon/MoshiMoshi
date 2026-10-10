import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ApiResponse as ApiEnvelope } from '@moshimoshi/shared';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { RegisterDeviceTokenDto } from './dto/register-device-token.dto';
import { UserService } from './services/user.service';

/** `request.user` once `JwtAuthGuard` has admitted the request. */
interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

/**
 * Spec 009 RF-13, RF-16: the device's push registration.
 *
 * The token is stored on the authenticated user's own row, derived from the
 * verified token subject, never from the body (RF-27): a client cannot register a
 * token against another account. One token per user by design, so a `PATCH`
 * replaces whatever device was registered before.
 *
 * A separate `DELETE` clears it on sign-out, which is what returns the account to
 * the "no push token registered" state that RF-16 treats as undeliverable.
 */
@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UserController {
  constructor(private readonly userService: UserService) {}

  @Patch('me/fcm-token')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Registra el token FCM del dispositivo (RF-13, RF-16)' })
  @ApiResponse({ status: 200, description: 'Token del dispositivo registrado.' })
  @ApiResponse({ status: 401, description: 'No autorizado.' })
  async registerDeviceToken(
    @Body() dto: RegisterDeviceTokenDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<ApiEnvelope<null>> {
    await this.userService.registerDeviceToken(request.user.user_id, dto.fcmToken);
    return { statusCode: 200, data: null, message: 'Dispositivo registrado.' };
  }

  @Delete('me/fcm-token')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Olvida el token FCM del dispositivo al cerrar sesión (RF-16)' })
  @ApiResponse({ status: 200, description: 'Token del dispositivo olvidado.' })
  @ApiResponse({ status: 401, description: 'No autorizado.' })
  async clearDeviceToken(@Req() request: AuthenticatedRequest): Promise<ApiEnvelope<null>> {
    await this.userService.clearDeviceToken(request.user.user_id);
    return { statusCode: 200, data: null, message: 'Dispositivo olvidado.' };
  }
}
