import type { ActiveCallService } from './active-call.service';
import type { CallComfortAudioService } from './call-comfort-audio.service';
import type { DeviceSipBridgeService } from './device-sip-bridge.service';
import {
  DIRECT_RING_TIMEOUT_MS,
  DirectReceptionService,
} from './direct-reception.service';
import type { VoicemailService } from './voicemail.service';

const CALL_ID = 'v3:direct-1';
const OTHER_CALL_ID = 'v3:direct-2';
const USER_ID = 7;
const CALL_ROW_ID = 3;

function harness() {
  const deviceSipBridge = {
    bridgeCallerToUserDevice: jest
      .fn()
      .mockResolvedValue({ bridged: true } as { bridged: boolean; reason?: string }),
    endRingingDeviceLeg: jest.fn().mockResolvedValue(true),
  };
  const comfortAudio = { stopRingback: jest.fn().mockResolvedValue(true) };
  const activeCall = { markAnswered: jest.fn().mockResolvedValue(undefined) };
  const voicemail = { start: jest.fn().mockResolvedValue(undefined) };

  const service = new DirectReceptionService(
    deviceSipBridge as unknown as DeviceSipBridgeService,
    comfortAudio as unknown as CallComfortAudioService,
    activeCall as unknown as ActiveCallService,
    voicemail as unknown as VoicemailService,
  );

  return { service, deviceSipBridge, comfortAudio, activeCall, voicemail };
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

  it('stops the ringback and records the answer once the legs meet (RF-4, RF-5)', async () => {
    const { service, comfortAudio, activeCall, voicemail } = harness();

    const outcome = await service.start(CALL_ID, USER_ID, CALL_ROW_ID);

    expect(outcome).toBe('bridged');
    expect(comfortAudio.stopRingback).toHaveBeenCalledWith(CALL_ID);
    expect(activeCall.markAnswered).toHaveBeenCalledWith(CALL_ID);
    expect(voicemail.start).not.toHaveBeenCalled();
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

  it('hands the caller to the mailbox when the device never answers (RF-8)', async () => {
    const { service, deviceSipBridge, voicemail } = harness();
    deviceSipBridge.bridgeCallerToUserDevice.mockResolvedValue({
      bridged: false,
      reason: 'device_unanswered',
    });

    expect(await service.start(CALL_ID, USER_ID, CALL_ROW_ID)).toBe('voicemail');
    expect(voicemail.start).toHaveBeenCalledWith(CALL_ID, USER_ID, CALL_ROW_ID);
  });

  it('sends a second simultaneous call to the mailbox instead of stealing the ringing one (RF-12)', async () => {
    const { service, deviceSipBridge, voicemail } = harness();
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
  });});
