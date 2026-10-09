import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { PrismaModule } from './prisma/prisma.module';
import { AudioModule } from './modules/audio/audio.module';
import { AuthModule } from './modules/auth/auth.module';
import { TelephonyModule } from './modules/telephony/telephony.module';
import { UserModule } from './modules/user/user.module';
import { HealthModule } from './health/health.module';

@Module({
  imports: [
    // Reads .env for DATABASE_URL, TELNYX_API_KEY, TELNYX_VERIFY_PROFILE_ID,
    // and DEFAULT_COUNTRY_CODE. Secrets stay in the environment and are never
    // bundled into the build (AGENTS.md 2.4).
    //
    // envFilePath is explicit on purpose. The default is ['.env'] resolved
    // against process.cwd(), and `pnpm --filter @moshimoshi/api` runs with cwd
    // set to apps/api — so a .env at the monorepo root is silently NOT read.
    // Prisma resolves it the same way. Keeping the file here makes one location
    // authoritative for both the CLI and the runtime.
    ConfigModule.forRoot({ isGlobal: true, cache: true, envFilePath: ['.env'] }),
    // Enables the @Cron jobs. Registered before AuthModule so a job's provider is
    // discovered on bootstrap; without it the decorator is inert and the job never
    // runs. The unverified-account cleanup that used to live here was removed with
    // SMS verification (2026-10-05) — registration now provisions the number inline.
    ScheduleModule.forRoot(),
    PrismaModule,
    AuthModule,
    TelephonyModule,
    // Spec 005. Imports TelephonyModule itself, so it must come after it to make
    // the one-way dependency explicit.
    AudioModule,
    UserModule,
    HealthModule,
  ],
})
export class AppModule {}
