import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';

import { AuthController } from './auth.controller';
import { AccountLockoutService } from './services/account-lockout.service';
import { AuthService } from './services/auth.service';
import { PasswordHasherService } from './services/password-hasher.service';
import { RegistrationService } from './services/registration.service';
import { TokenService } from './services/token.service';
import { UnverifiedAccountCleanupService } from './services/unverified-account-cleanup.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { TelephonyModule } from '../telephony/telephony.module';

@Module({
  // No global secret here on purpose: AuthService resolves JWT_SECRET from
  // ConfigService at call time, so a missing secret fails loudly on the first
  // sign instead of silently signing with an empty key.
  imports: [JwtModule.register({}), PassportModule, TelephonyModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    AccountLockoutService,
    PasswordHasherService,
    RegistrationService,
    TokenService,
    UnverifiedAccountCleanupService,
    JwtStrategy,
    JwtAuthGuard,
  ],
  exports: [
    AuthService,
    AccountLockoutService,
    PasswordHasherService,
    RegistrationService,
    TokenService,
    JwtAuthGuard,
  ],
})
export class AuthModule {}
