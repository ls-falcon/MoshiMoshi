import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ApiResponse as ApiEnvelope } from '@moshimoshi/shared';

import { AuthService, SessionTokens } from './services/auth.service';
import { RegistrationService, PhoneVerificationResultDto } from './services/registration.service';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterUserDto } from './dto/register-user.dto';
import { ResendCodeDto } from './dto/resend-code.dto';
import { SignInDto } from './dto/sign-in.dto';
import { VerifyCodeDto } from './dto/verify-code.dto';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly registrationService: RegistrationService,
    private readonly authService: AuthService,
  ) {}

  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Registra una cuenta y solicita el código de verificación (RF-1)' })
  @ApiResponse({ status: 201, description: 'Solicitud aceptada. El envío depende de la validación.' })
  async register(@Body() dto: RegisterUserDto): Promise<ApiEnvelope<{ email: string }>> {
    return this.registrationService.register(dto);
  }

  @Post('verify-phone')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verifica el código SMS y entrega la sesión inicial (RF-10, RF-11)' })
  @ApiResponse({ status: 200, description: 'Número verificado y número virtual asignado.' })
  @ApiResponse({ status: 400, description: 'Código incorrecto, expirado, o sin intentos disponibles.' })
  async verifyPhone(@Body() dto: VerifyCodeDto): Promise<ApiEnvelope<PhoneVerificationResultDto>> {
    return this.registrationService.verifyCode(dto);
  }

  @Post('resend-code')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Reenvía el código de verificación (RF-14)' })
  @ApiResponse({ status: 201, description: 'Solicitud aceptada.' })
  @ApiResponse({ status: 429, description: 'Se alcanzó el límite de 3 envíos por hora.' })
  async resendCode(@Body() dto: ResendCodeDto): Promise<ApiEnvelope<{ email: string }>> {
    return this.registrationService.resendVerificationCode(dto);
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
