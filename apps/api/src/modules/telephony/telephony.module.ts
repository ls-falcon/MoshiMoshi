import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TelnyxVerifyService } from './services/telnyx-verify.service';

/**
 * Owns the master Telnyx API key via `ConfigModule`. The key is read from the
 * environment and never returned to a client (AGENTS.md 2.4, RF-24).
 */
@Module({
  imports: [ConfigModule],
  providers: [TelnyxVerifyService],
  exports: [TelnyxVerifyService],
})
export class TelephonyModule {}
