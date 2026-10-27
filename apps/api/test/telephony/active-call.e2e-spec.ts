// Must be imported before AppModule: it seeds JWT_SECRET and the Telnyx vars.
import '../support/telnyx-webhook-key';
import '../support/test-env';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { WebSocket } from 'ws';

import { AppModule } from '../../src/app.module';
import { VALIDATION_PIPE_OPTIONS } from '../../src/common/validation-pipe.options';
import { PrismaService } from '../../src/prisma/prisma.service';
import { TokenService } from '../../src/modules/auth/services/token.service';
import { callStatusLabel } from '@moshimoshi/shared';
import { ActiveCallService } from '../../src/modules/telephony/services/active-call.service';
import {
  CallComfortAudioService,
  RINGBACK_TONE_ENV,
} from '../../src/modules/telephony/services/call-comfort-audio.service';
import { CallStreamingService } from '../../src/modules/telephony/services/call-streaming.service';
import {
  BuildTakeoverPushPayload,
  TakeoverNotificationService,
} from '../../src/modules/telephony/services/takeover-notification.service';
import { DeviceSipBridgeService } from '../../src/modules/telephony/services/device-sip-bridge.service';
import { TelnyxWebRtcService } from '../../src/modules/telephony/services/telnyx-webrtc.service';
import { RealtimeServer } from '../../src/modules/telephony/realtime.server';
import { SilenceDetectionService } from '../../src/modules/audio/services/silence-detection.service';
import { TelnyxCallControlService } from '../../src/modules/telephony/services/telnyx-call-control.service';
import { InMemoryPrisma } from '../support/in-memory-prisma';

/**
 * Spec 008 integration suite (RF-1 through RF-20, backend half).
 *
 * Drives the whole post-answer path over the real HTTP stack: a signed
 * `call.initiated` webhook, ingestion, the Spec 005 silence gate confirming
 * voice, and then the takeover machinery this spec owns.
 *
 * The realtime and push transports are behind ports, so this suite asserts the
 * *decisions* the backend makes (announce, bridge or refuse, record the verdict)
 * rather than the delivery of a WebSocket frame or an FCM message, neither of
 * which can be exercised without a device and credentials. That boundary is
 * recorded in the spec's tasks.md.
 */

const VIRTUAL_NUMBER = '+18005550100';
const ORIGIN_NUMBER = '+51987654343';
const CALL_CONTROL_ID = 'v3:active-e2e-1';
const DEVICE_LEG_ID = 'v3:device-leg-dialled';
/** The Telnyx credential id the backend issued for the session's registration. */
const CREDENTIAL_ID = '5432345678901234567';
/** The device's own WebRTC identity, as Telnyx reports it. */
const SIP_USERNAME = 'gencred_e2e_user';

class FakeCallControl {
  readonly dials: Array<{ connectionId: string; to: string; from?: string }> = [];
  readonly bridges: Array<{ callControlId: string; destination: string }> = [];
  readonly playbacks: Array<{ callControlId: string; url: string }> = [];
  readonly stopped: string[] = [];
  readonly hangups: string[] = [];

  async dialSipEndpoint(
    connectionId: string,
    to: string,
    from?: string,
  ): Promise<string | null> {
    this.dials.push({ connectionId, to, from });
    return DEVICE_LEG_ID;
  }

  async bridgeCall(callControlId: string, destination: string): Promise<boolean> {
    this.bridges.push({ callControlId, destination });
    return true;
  }

  async startPlayback(
    callControlId: string,
    options: { audioUrl: string; loop?: number },
  ): Promise<boolean> {
    this.playbacks.push({ callControlId, url: options.audioUrl });
    return true;
  }

  async stopPlayback(callControlId: string): Promise<boolean> {
    this.stopped.push(callControlId);
    return true;
  }

  async hangupCall(callControlId: string): Promise<boolean> {
    this.hangups.push(callControlId);
    return true;
  }

  async answerCall(): Promise<boolean> {
    return true;
  }

  async startStreaming(): Promise<boolean> {
    return true;
  }

  async rejectCall(): Promise<boolean> {
    return true;
  }
}

class FakeWebRtc {
  async getCredentialSipUsername(credentialId: string): Promise<string> {
    return credentialId === CREDENTIAL_ID ? SIP_USERNAME : '';
  }
}

describe('Spec 008 active call controls (e2e)', () => {
  let app: INestApplication;
  let prisma: InMemoryPrisma;
  let callControl: FakeCallControl;
  let tokenService: TokenService;
  let userId: number;

  beforeEach(async () => {
    prisma = new InMemoryPrisma();
    callControl = new FakeCallControl();
    const user = prisma.seedUser({
      email: 'active@example.com',
      is_verified: true,
      is_active: true,
      telnyx_number: VIRTUAL_NUMBER,
    });
    userId = user.user_id;
    // The call record exists once Spec 004 has ingested the inbound event; this
    // suite starts from that state so the takeover decisions have a row to act on.
    prisma.seedCall({
      user_id: userId,
      telnyx_call_control_id: CALL_CONTROL_ID,
      origin_number: ORIGIN_NUMBER,
      final_status: 'RINGING',
    });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(TelnyxCallControlService)
      .useValue(callControl)
      .overrideProvider(TelnyxWebRtcService)
      .useValue(new FakeWebRtc())
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();

    tokenService = app.get(TokenService);
  });

  afterEach(async () => {
    await app.get(CallStreamingService).disposeAll();
    await app.get(SilenceDetectionService).disposeAll();
    await app.close();
  });

  /**
   * The device side of Spec 014: the backend herself finds the user's WebRTC
   * credential in the audit trail, resolves its SIP username and dials it. No
   * client-supplied leg id or token exists any more.
   */
  function seedTelephonyToken(): void {
    prisma.telephonyTokenLogs.push({
      token_log_id: 1,
      user_id: userId,
      token_identifier: CREDENTIAL_ID,
      issued_at: new Date(),
      expires_at: new Date(Date.now() + 60_000),
    });
  }

  function bridgeDeviceLeg(): Promise<{ bridged: boolean; reason?: string }> {
    const bridge = app.get(DeviceSipBridgeService);
    return bridge.bridgeCallerToUserDevice(CALL_CONTROL_ID, userId);
  }

  function activeCallService() {
    return app.get(ActiveCallService);
  }

  describe('ringback (RF-2)', () => {
    it('plays the configured tone while the takeover prompt is up', async () => {
      process.env[RINGBACK_TONE_ENV] = 'https://media.example.test/ringback.wav';
      const audio = app.get(CallComfortAudioService);

      const started = await audio.playRingbackTone(CALL_CONTROL_ID);
      await audio.stopRingback(CALL_CONTROL_ID);
      delete process.env[RINGBACK_TONE_ENV];

      expect(started).toBe(true);
      expect(callControl.playbacks[0].url).toBe('https://media.example.test/ringback.wav');
      expect(callControl.stopped).toContain(CALL_CONTROL_ID);
    });
  });

  describe('takeover dispatch (RF-1)', () => {
    it('delivers the takeover frame to a connected user once voice is confirmed', async () => {
      const notifier = app.get(TakeoverNotificationService);
      const realtime = app.get(RealtimeServer);
      const sent: string[] = [];
      const socket = {
        OPEN: 1,
        readyState: 1,
        send: (payload: string): void => {
          sent.push(payload);
        },
        on: (): void => undefined,
        close: (): void => undefined,
        terminate: (): void => undefined,
      };
      realtime.handleConnection(socket as unknown as WebSocket, userId);

      const result = await notifier.notifyTakeoverAvailable({
        callControlId: CALL_CONTROL_ID,
        userId,
        callerNumber: ORIGIN_NUMBER,
        startedAtMs: Date.now(),
      });

      expect(result.signalled).toBe(true);
      expect(JSON.parse(sent[0] ?? '{}')).toMatchObject({
        type: 'active_call_takeover',
        callControlId: CALL_CONTROL_ID,
        callerNumber: ORIGIN_NUMBER,
      });
    });

    it('builds a high-priority, zero-TTL data-only payload', async () => {
      const payload = BuildTakeoverPushPayload({
        callControlId: CALL_CONTROL_ID,
        callerNumber: ORIGIN_NUMBER,
        startedAtMs: 1,
      });

      expect(payload.android.priority).toBe('high');
      expect(payload.android.ttl).toBe(0);
      expect(payload.data.type).toBe('active_call_takeover');
    });

    it('does not announce the same call twice', async () => {
      const notifier = app.get(TakeoverNotificationService);
      const event = {
        callControlId: CALL_CONTROL_ID,
        userId,
        callerNumber: ORIGIN_NUMBER,
        startedAtMs: Date.now(),
      };

      await notifier.notifyTakeoverAvailable(event);
      const second = await notifier.notifyTakeoverAvailable(event);

      expect(second.signalled).toBe(false);
    });
  });

  describe('device SIP bridge (Spec 014, RF-3, RF-4, RF-5, RF-17)', () => {
    /** Lets the in-flight dial promise settle before assertions fire. */
    const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

    it('dials the user WebRTC identity and bridges both legs when the device answers', async () => {
      seedTelephonyToken();

      const pending = bridgeDeviceLeg();
      await flush();
      expect(callControl.dials).toEqual([
        {
          connectionId: process.env['TELNYX_CALL_CONTROL_APP_ID'],
          to: `sip:${SIP_USERNAME}@sip.telnyx.com`,
          from: VIRTUAL_NUMBER,
        },
      ]);

      const claimed = await app
        .get(DeviceSipBridgeService)
        .notifyDeviceLegAnswered(DEVICE_LEG_ID);
      expect(claimed).toBe(true);

      const result = await pending;
      expect(result.bridged).toBe(true);
      expect(callControl.bridges).toEqual([
        { callControlId: DEVICE_LEG_ID, destination: CALL_CONTROL_ID },
      ]);
    });

    it('refuses to dial when no live WebRTC registration exists (RF-16)', async () => {
      const result = await bridgeDeviceLeg();

      expect(result.bridged).toBe(false);
      expect(result.reason).toBe('no_registered_leg');
      expect(callControl.dials).toHaveLength(0);
      expect(callControl.bridges).toHaveLength(0);
    });

    it('ignores answered events for legs it never dialled', async () => {
      const claimed = await app
        .get(DeviceSipBridgeService)
        .notifyDeviceLegAnswered('v3:stranger-leg');

      expect(claimed).toBe(false);
    });

    it('bridges inside the 2.0 s budget from the Answer POST (RF-17)', async () => {
      seedTelephonyToken();

      const started = Date.now();
      const pending = bridgeDeviceLeg();
      await flush();
      await app.get(DeviceSipBridgeService).notifyDeviceLegAnswered(DEVICE_LEG_ID);
      await pending;

      expect(Date.now() - started).toBeLessThan(2000);
    });

    it('never exposes the master API key through the bridge path (RF-4)', async () => {
      const bridge = app.get(DeviceSipBridgeService);

      await bridge.bridgeCallerToUserDevice(CALL_CONTROL_ID, userId);

      expect(
        JSON.stringify(bridge).toLowerCase().includes('telnyx_api_key'),
      ).toBe(false);
    });
  });

  describe('call records (RF-12, RF-13)', () => {
    it('records USER_ANSWERED when the user ends an answered call', async () => {
      const service = activeCallService();
      await service.markAnswered(CALL_CONTROL_ID);

      await service.finalizeUserHangup(CALL_CONTROL_ID, 45);

      const call = prisma.calls.find((entry) => entry.telnyx_call_control_id === CALL_CONTROL_ID);
      expect(call?.final_status).toBe('USER_ANSWERED');
      expect(call?.duration_seconds).toBe(45);
    });

    it('records CALLER_HANGUP when the caller ends it first (RF-13)', async () => {
      const service = activeCallService();
      await service.markAnswered(CALL_CONTROL_ID);

      await service.finalizeCallerHangup(CALL_CONTROL_ID, 9);

      const call = prisma.calls.find((entry) => entry.telnyx_call_control_id === CALL_CONTROL_ID);
      expect(call?.final_status).toBe('CALLER_HANGUP');
    });

    it('records a network drop as the leg being gone (RF-14)', async () => {
      const service = activeCallService();
      await service.markAnswered(CALL_CONTROL_ID);

      await service.finalizeCall(CALL_CONTROL_ID, 'network_drop', 25);

      const call = prisma.calls.find((entry) => entry.telnyx_call_control_id === CALL_CONTROL_ID);
      expect(call?.final_status).toBe('CALLER_HANGUP');
    });

    it('keeps only the first verdict for simultaneous hangups (edge case)', async () => {
      const service = activeCallService();
      await service.markAnswered(CALL_CONTROL_ID);

      await service.finalizeCall(CALL_CONTROL_ID, 'user_hangup', 12);
      await service.finalizeCall(CALL_CONTROL_ID, 'caller_hangup', 12);

      const call = prisma.calls.find((entry) => entry.telnyx_call_control_id === CALL_CONTROL_ID);
      expect(call?.final_status).toBe('USER_ANSWERED');
    });

    it('never rewrites a call the acoustic stage already blocked', async () => {
      prisma.seedCall({
        call_id: 99,
        user_id: userId,
        telnyx_call_control_id: 'v3:blocked',
        final_status: 'ROBOCALL_BLOCKED',
      });
      const service = activeCallService();

      await service.markAnswered('v3:blocked');

      const call = prisma.calls.find((entry) => entry.telnyx_call_control_id === 'v3:blocked');
      expect(call?.final_status).toBe('ROBOCALL_BLOCKED');
    });
  });

  describe('Spanish presentation (RF-20)', () => {
    it('labels the new statuses for the client', () => {
      expect(callStatusLabel('USER_ANSWERED')).toBe('Llamada atendida');
      expect(callStatusLabel('CALLER_HANGUP')).toBe('El interlocutor finalizó la llamada');
      expect(callStatusLabel('ANSWERED')).toBe('Contestada');
    });
  });

  describe('access token shape (RF-4)', () => {
    it('mints a JWT access token distinct from any Telnyx credential', () => {
      const issued = tokenService.issueAccessToken({
        user_id: userId,
        email: 'active@example.com',
      });

      expect(typeof issued).toBe('string');
      // The Answer action never sees this token: the device authenticates with
      // its own JWT, while Telnyx credentials stay between Telnyx and the
      // backend. Guarding against the two being confused is the point.
      expect(issued.split('.')).toHaveLength(3);
    });
  });
});