import { Module } from '@nestjs/common';

import { FilteringModule } from '../filtering/filtering.module';
import { IdentityModule } from '../identity/identity.module';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';

import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CallActionController } from './call-action.controller';
import { CallController } from './call.controller';
import { CallEventParserService } from './services/call-event-parser.service';
import { CallHistoryService } from './services/call-history.service';
import { ActiveCallService } from './services/active-call.service';
import { AnswerOfferRegistry } from './services/answer-offer.registry';
import { AnswerOfferService } from './services/answer-offer.service';
import { DeviceSipBridgeService } from './services/device-sip-bridge.service';
import { DirectReceptionService, DIRECT_RING_PUSH_PORT } from './services/direct-reception.service';
import { CallComfortAudioService } from './services/call-comfort-audio.service';
import { CallStreamingService } from './services/call-streaming.service';
import { MediaStreamServer } from './media-stream.server';
import { RealtimeServer } from './realtime.server';
import { RingbackToneController } from './ringback-tone.controller';
import { VoicemailGreetingToneController } from './voicemail-greeting-tone.controller';
import { LoggingTakeoverPushService } from './telephony-default-ports';
import { FirebaseAdminMessagingClient } from './services/firebase-admin-messaging.client';
import { FcmTakeoverPushService } from './services/fcm-takeover-push.service';
import {
  TAKEOVER_PUSH_PORT as TAKEOVER_PUSH,
  TAKEOVER_SIGNAL_PORT as TAKEOVER_SIGNAL,
} from './services/takeover-notification.service';
import { InboundCallService } from './services/inbound-call.service';
import {
  AssistantScreeningService,
  SCREENING_UPDATE_PORT,
} from './services/assistant-screening.service';
import { VoicemailService, VOICEMAIL_PUSH_PORT } from './services/voicemail.service';
import { TakeoverNotificationService } from './services/takeover-notification.service';
import { TelnyxCallControlService } from './services/telnyx-call-control.service';
import { TelephonyRateLimiterService } from './services/telephony-rate-limiter.service';
import { TelephonyService } from './services/telephony.service';
import { TelnyxWebRtcService } from './services/telnyx-webrtc.service';
import { VirtualNumberService } from './services/virtual-number.service';
import { TelephonyController } from './telephony.controller';
import { TelephonyWebhookController } from './telephony-webhook.controller';
import { VoicemailController } from './voicemail.controller';

/**
 * Owns the master Telnyx API key via `ConfigModule`. The key is read from the
 * environment and never returned to a client (AGENTS.md 2.4, RF-24 / Spec 003
 * RF-2, RF-13).
 *
 * `JwtAuthGuard` is provided here directly rather than importing `AuthModule`,
 * which would close a cycle: `AuthModule` already imports this module for its
 * number pool and call control services. The guard only needs the `jwt` strategy,
 * which `AuthModule` provides locally. `JwtModule.register({})` is imported here
 * for the same reason `RealtimeServer` needs a `JwtService` to verify the access
 * token on a WebSocket upgrade; it carries no secret, since the token is verified
 * against `JWT_SECRET` read from config.
 */
@Module({
  imports: [ConfigModule, FilteringModule, IdentityModule, JwtModule.register({})],
  controllers: [
    TelephonyController,
    TelephonyWebhookController,
    CallController,
    CallActionController,
    // Spec 009 RF-19: the public ringback asset Telnyx fetches for comfort audio.
    RingbackToneController,
    // Spec 019 RF-5: the public greeting cue for a call handed to the mailbox.
    VoicemailGreetingToneController,
    VoicemailController,
  ],
  providers: [
    TelnyxWebRtcService,
    TelephonyRateLimiterService,
    TelephonyService,
    VirtualNumberService,
    TelnyxCallControlService,
    CallEventParserService,
    InboundCallService,
    VoicemailService,
    CallHistoryService,
    CallStreamingService,
    // Spec 005 RF-1: the WebSocket server Telnyx pushes call media to. It is a
    // plain provider (not a `@WebSocketGateway`) so booting `AppModule` never
    // requires a WebSocket adapter to be configured.
    MediaStreamServer,
    CallComfortAudioService,
    ActiveCallService,
    DeviceSipBridgeService,
    DirectReceptionService,
    // Spec 017 RF-2: the wake-up push that precedes a direct-ring dial. It shares
    // the FCM transport with the takeover and voicemail pushes; with no Firebase
    // credentials the port is inert and the dial still happens.
    {
      provide: DIRECT_RING_PUSH_PORT,
      useFactory: (config: ConfigService, prisma: PrismaService) =>
        FirebaseAdminMessagingClient.isConfigured(config)
          ? new FcmTakeoverPushService(new FirebaseAdminMessagingClient(config), prisma)
          : { dispatchDirectRing: async () => false },
      inject: [ConfigService, PrismaService],
    },
    TakeoverNotificationService,
    // Spec 009: the offer lifecycle. `AnswerOfferService` satisfies
    // `ScreeningHandoffPort`, so AudioModule binds it to that token; it is
    // exported below for that reason.
    AnswerOfferRegistry,
    AnswerOfferService,
    // Spec 008 RF-1: the per-user realtime channel. It satisfies
    // `TakeoverSignalPort`, so it is bound to the port below.
    RealtimeServer,
    { provide: TAKEOVER_SIGNAL, useExisting: RealtimeServer },
    // Spec 018: transcript updates use the same authenticated channel.
    { provide: SCREENING_UPDATE_PORT, useExisting: RealtimeServer },
    AssistantScreeningService,
    // Spec 008 RF-1 / Spec 009 RF-16: bind the real FCM transport when a Firebase
    // service account is configured, and the inert logging port otherwise. The
    // fallback is not a stub kept for tidiness: with no credentials an offer is
    // genuinely undeliverable, and reporting that honestly is what lets
    // `TakeoverNotificationService` conclude the call instead of waiting 15 s.
    {
      provide: TAKEOVER_PUSH,
      useFactory: (config: ConfigService, prisma: PrismaService) =>
        FirebaseAdminMessagingClient.isConfigured(config)
          ? new FcmTakeoverPushService(new FirebaseAdminMessagingClient(config), prisma)
          : new LoggingTakeoverPushService(),
      inject: [ConfigService, PrismaService],
    },
    // Spec 019: the same transport, addressed by a voicemail payload.
    {
      provide: VOICEMAIL_PUSH_PORT,
      useFactory: (config: ConfigService, prisma: PrismaService) =>
        FirebaseAdminMessagingClient.isConfigured(config)
          ? new FcmTakeoverPushService(new FirebaseAdminMessagingClient(config), prisma)
          : {
              dispatchVoicemail: async () => false,
            },
      inject: [ConfigService, PrismaService],
    },
    JwtAuthGuard,
  ],
  exports: [
    TelnyxWebRtcService,
    TelephonyService,
    VirtualNumberService,
    // Spec 005: the audio module drives the silence gate from this service's
    // stream events, so it must be importable from outside.
    CallStreamingService,
    TelnyxCallControlService,
    // Spec 009: AudioModule aliases this to `SCREENING_HANDOFF_PORT` so a human
    // verdict from the robocall stage reaches the offer lifecycle.
    AnswerOfferService,
  ],
})
export class TelephonyModule {}
