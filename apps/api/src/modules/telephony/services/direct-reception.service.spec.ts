import type { ActiveCallService } from './active-call.service';
import type { CallComfortAudioService } from './call-comfort-audio.service';
import type { DeviceSipBridgeService } from './device-sip-bridge.service';
import type { PrismaService } from '../../../prisma/prisma.service';
import type { ConfigService } from '@nestjs/config';
import {
  DIRECT_RING_TIMEOUT_MS,
  DirectReceptionService,
} from './direct-reception.service';
import type { DirectRingPushPort } from './direct-reception.service';
import type { VoicemailService } from './voicemail.service';

const CALL_ID = 'v3:direct-1';
const OTHER_CALL_ID = 'v3:direct-2';
const USER_ID = 7;
const CALL_ROW_ID = 3;

function harness() {
  const ringingLegs: Array<{ deviceLegId: string; callerLegId: string }> = [];
  const deviceSipBridge = {
    bridgeCallerToUserDevice: jest
      .fn()
      .mockResolvedValue({ bridged: true } as { bridged: boolean; reason?: string }),
    endRingingDeviceLeg: jest.fn().mockResolvedValue(true),
    findRingingCall: jest.fn((deviceLegId: string) => {
      const leg = ringingLegs.find((entry) => entry.deviceLegId === deviceLegId);
      return leg === undefined ? null : { callerLegId: leg.callerLegId };
    }),
  };
  const comfortAudio = { stopRingback: jest.fn().mockResolvedValue(true) };
  const activeCall = { markAnswered: jest.fn().mockResolvedValue(undefined) };
  const voicemail = { start: jest.fn().mockResolvedValue(undefined) };
  const push = { dispatchDirectRing: jest.fn().mockResolvedValue(true) };
  // The registration window is a delay, not a behaviour: tests run it at zero.
  const config = { get: jest.fn().mockReturnValue('0') };
  const prisma = {
    call: {
      findFirst: jest.fn().mockResolvedValue({ call_id: CALL_ROW_ID, origin_number: '+51999999999', started_at: new Date() }),
      findUnique: jest.fn().mockResolvedValue({
        origin_number: '+51999999999',
        started_at: new Date(),
        ended_at: null,
        final_status: 'RINGING',
      }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const service = new DirectReceptionService(
    deviceSipBridge as unknown as DeviceSipBridgeService,
    comfortAudio as unknown as CallComfortAudioService,
    activeCall as unknown as ActiveCallService,
    voicemail as unknown as VoicemailService,
    prisma as unknown as PrismaService,
    push as unknown as DirectRingPushPort,
    config as unknown as ConfigService,
  );

  return {
    service,
    deviceSipBridge,
    comfortAudio,
    activeCall,
    voicemail,
    prisma,
    push,
    config,
    ringingLegs,
  };
}

describe('DirectReceptionService (Spec 017 Task 1)', () => {
  it('rings the device for the spec 30-second window, not the offer window (RF-8, RF-17)', async () => {
    const { service, deviceSipBridge } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);

    expect(DIRECT_RING_TIMEOUT_MS).toBe(30_000);
    expect(deviceSipBridge.bridgeCallerToUserDevice).toHaveBeenCalledWith(CALL_ID, USER_ID, {
      answerTimeoutMs: 30_000,
    });
  });

  it('announces the call before dialling, so the idle app can register (RF-2)', async () => {
    const { service, push, deviceSipBridge } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);

    expect(push.dispatchDirectRing).toHaveBeenCalledWith(USER_ID, {
      type: 'direct_call_ringing',
      callControlId: CALL_ID,
      callerNumber: '+51999999999',
      startedAtMs: expect.any(Number),
    });
    // The announcement has to precede the dial, or the leg has nowhere to land.
    expect(push.dispatchDirectRing.mock.invocationCallOrder[0]).toBeLessThan(
      deviceSipBridge.bridgeCallerToUserDevice.mock.invocationCallOrder[0],
    );
  });

  it('dials anyway when the announcement cannot be delivered (RF-12)', async () => {
    const { service, push, deviceSipBridge } = harness();
    push.dispatchDirectRing.mockResolvedValue(false);

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);

    expect(deviceSipBridge.bridgeCallerToUserDevice).toHaveBeenCalledTimes(1);
  });

  it('stops the ringback and records the answer once the legs meet (RF-4, RF-5, RF-16)', async () => {
    const { service, comfortAudio, activeCall, voicemail, prisma } = harness();

    const outcome = await service.start(CALL_ID, USER_ID, CALL_ROW_ID);

    expect(outcome).toBe('bridged');
    expect(comfortAudio.stopRingback).toHaveBeenCalledWith(CALL_ID);
    expect(activeCall.markAnswered).toHaveBeenCalledWith(CALL_ID);
    expect(voicemail.start).not.toHaveBeenCalled();
    expect(prisma.call.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { direct_outcome: 'ANSWERED' } }),
    );
  });

  it('hands the caller to the mailbox when the device cannot be dialled (RF-12)', async () => {
    const { service, deviceSipBridge, voicemail } = harness();
    deviceSipBridge.bridgeCallerToUserDevice.mockResolvedValue({
      bridged: false,
      reason: 'dial_failed',
    });

    const outcome = await service.start(CALL_ID, USER_ID, CALL_ROW_ID);

    expect(outcome).toBe('voicemail');
    expect(voicemail.start).toHaveBeenCalledWith(CALL_ID, USER_ID, CALL_ROW_ID);
  });

  it('hands the caller to the mailbox when the device never answers (RF-8, RF-16)', async () => {
    const { service, deviceSipBridge, voicemail, prisma } = harness();
    deviceSipBridge.bridgeCallerToUserDevice.mockResolvedValue({
      bridged: false,
      reason: 'device_unanswered',
    });

    expect(await service.start(CALL_ID, USER_ID, CALL_ROW_ID)).toBe('voicemail');
    expect(voicemail.start).toHaveBeenCalledWith(CALL_ID, USER_ID, CALL_ROW_ID);
    expect(prisma.call.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { direct_outcome: 'MISSED' } }),
    );
  });

  it('records a caller hangup without opening a mailbox (RF-16)', async () => {
    const { service, deviceSipBridge, voicemail, prisma } = harness();
    deviceSipBridge.bridgeCallerToUserDevice.mockResolvedValue({
      bridged: false,
      reason: 'caller_hangup',
    });

    expect(await service.start(CALL_ID, USER_ID, CALL_ROW_ID)).toBe('caller_hangup');
    expect(voicemail.start).not.toHaveBeenCalled();
    expect(prisma.call.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ final_status: 'MISSED', direct_outcome: 'MISSED' }),
      }),
    );
  });

  it('does not open a mailbox after the caller already hung up (RF-12)', async () => {
    const { service, deviceSipBridge, voicemail, prisma } = harness();
    deviceSipBridge.bridgeCallerToUserDevice.mockResolvedValue({
      bridged: false,
      reason: 'device_unanswered',
    });
    // The row was already concluded: this is the stale-watchdog shape that used to
    // leave a voicemail row and a push for audio that never existed.
    prisma.call.findUnique.mockResolvedValue({
      started_at: new Date(),
      ended_at: new Date(),
      final_status: 'CALLER_HANGUP',
    });

    expect(await service.start(CALL_ID, USER_ID, CALL_ROW_ID)).toBe('caller_hangup');
    expect(voicemail.start).not.toHaveBeenCalled();
  });

  it('sends a second simultaneous call to the mailbox instead of stealing the ringing one (RF-12)', async () => {    const { service, deviceSipBridge, voicemail } = harness();
    let release: (value: { bridged: boolean }) => void = () => undefined;
    deviceSipBridge.bridgeCallerToUserDevice.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );

    const first = service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    const second = await service.start(OTHER_CALL_ID, USER_ID, CALL_ROW_ID + 1);

    expect(second).toBe('voicemail');
    expect(voicemail.start).toHaveBeenCalledWith(OTHER_CALL_ID, USER_ID, CALL_ROW_ID + 1);

    release({ bridged: true });
    expect(await first).toBe('bridged');
    // The second call was never dialled: only the first asked for a device leg.
    expect(deviceSipBridge.bridgeCallerToUserDevice).toHaveBeenCalledTimes(1);
  });

  it('ignores a repeated start for the same call (idempotency)', async () => {
    const { service, deviceSipBridge } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    const again = await service.start(CALL_ID, USER_ID, CALL_ROW_ID);

    expect(again).toBe('already_active');
    expect(deviceSipBridge.bridgeCallerToUserDevice).toHaveBeenCalledTimes(1);
  });

  it('forgets the call when it ends, so the same id can be rung again', async () => {
    const { service, deviceSipBridge } = harness();
    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);

    service.forget(CALL_ID);
    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);

    expect(deviceSipBridge.bridgeCallerToUserDevice).toHaveBeenCalledTimes(2);
  });

  it('ends the ringing leg when even the mailbox cannot start (best effort)', async () => {
    const { service, deviceSipBridge, voicemail, comfortAudio } = harness();
    deviceSipBridge.bridgeCallerToUserDevice.mockResolvedValue({ bridged: false });
    voicemail.start.mockRejectedValue(new Error('db down'));

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);

    expect(deviceSipBridge.endRingingDeviceLeg).toHaveBeenCalledWith(CALL_ID);
    expect(comfortAudio.stopRingback).toHaveBeenCalledWith(CALL_ID);
  });

  it('stops ringing the account after the call settles, so the next call can ring', async () => {
    const { service, deviceSipBridge } = harness();

    await service.start(CALL_ID, USER_ID, CALL_ROW_ID);
    await service.start(OTHER_CALL_ID, USER_ID, CALL_ROW_ID + 1);

    expect(deviceSipBridge.bridgeCallerToUserDevice).toHaveBeenCalledTimes(2);
    expect(service.ringingCount).toBe(0);
  });

  describe('what the device shows (Spec 017 RF-2, RF-18)', () => {
    it('resolves the caller behind a ringing leg, scoped to the owner', async () => {
      const { service, prisma, ringingLegs } = harness();
      ringingLegs.push({ deviceLegId: 'v3:device-leg', callerLegId: CALL_ID });

      const ringing = await service.ringingCall('v3:device-leg', USER_ID);

      expect(ringing).toEqual({
        callerCallControlId: CALL_ID,
        callerNumber: '+51999999999',
        startedAt: expect.any(String),
      });
      expect(prisma.call.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { telnyx_call_control_id: CALL_ID, user_id: USER_ID },
        }),
      );
    });

    it('answers null for a leg that is not ringing, so the invite cannot be adopted', async () => {
      const { service } = harness();

      await expect(service.ringingCall('v3:unknown', USER_ID)).resolves.toBeNull();
    });

    it('answers null when the call belongs to another account', async () => {
      const { service, prisma, ringingLegs } = harness();
      ringingLegs.push({ deviceLegId: 'v3:device-leg', callerLegId: CALL_ID });
      prisma.call.findFirst.mockResolvedValue(null);

      await expect(service.ringingCall('v3:device-leg', USER_ID)).resolves.toBeNull();
    });
  });

  describe('declining a direct call (Spec 017 RF-7)', () => {
    it('ends the ringing leg and hands the caller to the mailbox', async () => {
      const { service, deviceSipBridge, voicemail } = harness();

      const outcome = await service.declineRinging(CALL_ID, USER_ID);

      expect(outcome).toBe('voicemail');
      expect(deviceSipBridge.endRingingDeviceLeg).toHaveBeenCalledWith(CALL_ID);
      expect(voicemail.start).toHaveBeenCalledWith(CALL_ID, USER_ID, CALL_ROW_ID);
    });

    it('reports not found for a call that is not the caller’s own', async () => {
      const { service, deviceSipBridge, voicemail, prisma } = harness();
      prisma.call.findFirst.mockResolvedValue(null);

      await expect(service.declineRinging(CALL_ID, USER_ID)).resolves.toBe('not_found');
      expect(deviceSipBridge.endRingingDeviceLeg).not.toHaveBeenCalled();
      expect(voicemail.start).not.toHaveBeenCalled();
    });
  });
});
