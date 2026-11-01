import { Body, Controller, HttpCode, HttpStatus, Ip, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ApiResponse as ApiEnvelope } from '@moshimoshi/shared';

import { AuthService, SessionTokens } from './services/auth.service';
import {
  RegistrationService,
  RegistrationResultDto,
} from './services/registration.service';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterUserDto } from './dto/register-user.dto';
import { SignInDto } from './dto/sign-in.dto';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly registrationService: RegistrationService,
    private readonly authService: AuthService,
  ) {}

  /**
   * Registration is one request: it provisions the virtual number and returns
   * the session, with no verification step (Spec 001 as amended 2026-11-01).
   *
   * `data` is `null` on the generic acknowledgement, which is what an already
   * registered email **or** telephone number returns. The two are deliberately
   * indistinguishable (RF-5).
   *
   * The client IP is threaded through for the per-IP registration throttle.
   */
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Registra una cuenta y entrega la sesión inicial' })
  @ApiResponse({ status: 201, description: 'Cuenta creada y sesión emitida.' })
  @ApiResponse({ status: 400, description: 'Datos inválidos o sin números virtuales disponibles.' })
  @ApiResponse({ status: 429, description: 'Demasiados registros desde esta dirección.' })
  async register(
    @Body() dto: RegisterUserDto,
    @Ip() clientIp: string,
  ): Promise<ApiEnvelope<RegistrationResultDto | null>> {
    return this.registrationService.register(dto, clientIp);
  }

  /**
   * RF-18 is satisfied at the transport layer: every route is served over HTTPS
   * by the AWS ALB (TLS termination) and never over plain HTTP in staging or
   * production. No application code downgrades the scheme.
   */
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Inicia sesión y entrega la sesión rotativa (RF-1, RF-8)' })
  @ApiResponse({ status: 200, description: 'Sesión emitida.' })
  @ApiResponse({ status: 401, description: 'Credenciales inválidas.' })
  @ApiResponse({ status: 403, description: 'Cuenta no verificada o desactivada.' })
  @ApiResponse({ status: 429, description: 'Cuenta bloqueada temporalmente.' })
  async login(@Body() dto: SignInDto): Promise<ApiEnvelope<SessionTokens>> {
    return this.authService.signIn(dto);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rota la sesión con el refresh token presentado (RF-5, RF-7)' })
  @ApiResponse({ status: 200, description: 'Sesión renovada; el token presentado quedó revocado.' })
  @ApiResponse({ status: 401, description: 'Token de actualización inválido, expirado o revocado.' })
  async refresh(@Body() dto: RefreshTokenDto): Promise<ApiEnvelope<SessionTokens>> {
    return this.authService.refreshSession(dto);
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoca el refresh token presentado (RF-11)' })
  @ApiResponse({ status: 200, description: 'Sesión cerrada.' })
  async logout(@Body() dto: RefreshTokenDto): Promise<ApiEnvelope<null>> {
    return this.authService.signOut(dto);
  }
}
