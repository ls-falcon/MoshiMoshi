import { Module } from '@nestjs/common';

import { FilteringModule } from '../filtering/filtering.module';
import { ConfigModule } from '@nestjs/config';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CallController } from './call.controller';
import { CallEventParserService } from './services/call-event-parser.service';
import { CallHistoryService } from './services/call-history.service';
import { ActiveCallService } from './services/active-call.service';
import { CallComfortAudioService } from './services/call-comfort-audio.service';
import { CallStreamingService } from './services/call-streaming.service';
import {
  ConfiguredSipAddressService,
  LoggingTakeoverPushService,
  LoggingTakeoverSignalService,
  ShapeOnlyEphemeralTokenGuard,
} from './telephony-default-ports';
import {
  TAKEOVER_PUSH_PORT as TAKEOVER_PUSH,
  TAKEOVER_SIGNAL_PORT as TAKEOVER_SIGNAL,
} from './services/takeover-notification.service';
import {
  EPHEMERAL_TOKEN_GUARD as TOKEN_GUARD,
  VOICE_SIP_ADDRESS_PORT as SIP_ADDRESS,
} from './services/voice-bridge.service';
import { InboundCallService } from './services/inbound-call.service';
import { TakeoverNotificationService } from './services/takeover-notification.service';
import { TelnyxCallControlService } from './services/telnyx-call-control.service';
import { VoiceBridgeService } from './services/voice-bridge.service';
import { TelephonyRateLimiterService } from './services/telephony-rate-limiter.service';
import { TelephonyService } from './services/telephony.service';
import { TelnyxVerifyService } from './services/telnyx-verify.service';
import { TelnyxWebRtcService } from './services/telnyx-webrtc.service';
import { VirtualNumberService } from './services/virtual-number.service';
import { TelephonyController } from './telephony.controller';
import { TelephonyWebhookController } from './telephony-webhook.controller';

/**
 * Owns the master Telnyx API key via `ConfigModule`. The key is read from the
 * environment and never returned to a client (AGENTS.md 2.4, RF-24 / Spec 003
 * RF-2, RF-13).
 *
 * `JwtAuthGuard` is provided here directly rather than importing `AuthModule`,
 * which would close a cycle: `AuthModule` already imports this module for
 * `TelnyxVerifyService`. The guard only needs the `jwt` strategy, which
 * `AuthModule` registers once for the whole application.
 */
@Module({
  imports: [ConfigModule, FilteringModule],
  controllers: [TelephonyController, TelephonyWebhookController, CallController],
  providers: [
    TelnyxVerifyService,
    TelnyxWebRtcService,
    TelephonyRateLimiterService,
    TelephonyService,
    VirtualNumberService,
    TelnyxCallControlService,
    CallEventParserService,
    InboundCallService,
    CallHistoryService,
    CallStreamingService,
    CallComfortAudioService,
    ActiveCallService,
    VoiceBridgeService,
    TakeoverNotificationService,
    LoggingTakeoverSignalService,
    LoggingTakeoverPushService,
    ConfiguredSipAddressService,
    ShapeOnlyEphemeralTokenGuard,
    { provide: TAKEOVER_SIGNAL, useExisting: LoggingTakeoverSignalService },
    { provide: TAKEOVER_PUSH, useExisting: LoggingTakeoverPushService },
    { provide: SIP_ADDRESS, useExisting: ConfiguredSipAddressService },
    { provide: TOKEN_GUARD, useExisting: ShapeOnlyEphemeralTokenGuard },
    JwtAuthGuard,
  ],
  exports: [
    TelnyxVerifyService,
    TelnyxWebRtcService,
    TelephonyService,
    VirtualNumberService,
    // Spec 005: the audio module drives the silence gate from this service's
    // stream events, so it must be importable from outside.
    CallStreamingService,
    TelnyxCallControlService,
  ],
})
export class TelephonyModule {}
