import type { ConfigService } from '@nestjs/config';

import type { PrismaService } from '../../../prisma/prisma.service';
import { DeviceSipBridgeService } from './device-sip-bridge.service';
import type { ActiveCallService } from './active-call.service';
import type { TelnyxCallControlService } from './telnyx-call-control.service';
import type { TelnyxWebRtcService } from './telnyx-webrtc.service';

const CALLER_LEG = 'v3:caller-leg';
const DEVICE_LEG = 'v3:device-leg';
const USER = 7;

function harness() {
  const prisma = {
    telephonyTokenLog: {
      findFirst: jest.fn().mockResolvedValue({ token_identifier: 'cred-1' }),
    },
    user: {
      findFirst: jest.fn().mockResolvedValue({ telnyx_number: '+18005550100' }),
    },
  };
  const webrtc = {
    getCredentialSipUsername: jest.fn().mockResolvedValue('sip-user'),
  };
  const callControl = {
    dialSipEndpoint: jest.fn().mockResolvedValue(DEVICE_LEG),
    hangupCall: jest.fn().mockResolvedValue(true),
    bridgeCall: jest.fn().mockResolvedValue(true),
  };
  const config = {
    get: jest.fn((key: string) =>
      key === 'TELNYX_CALL_CONTROL_APP_ID' ? 'app-1' : undefined,
    ),
  };
  const activeCall = {
    finalizeUserHangup: jest.fn().mockResolvedValue(undefined),
  };

  const service = new DeviceSipBridgeService(
    prisma as unknown as PrismaService,
    webrtc as unknown as TelnyxWebRtcService,
    callControl as unknown as TelnyxCallControlService,
    config as unknown as ConfigService,
    activeCall as unknown as ActiveCallService,
  );

  return { service, prisma, webrtc, callControl, activeCall };
}

describe('DeviceSipBridgeService (Spec 017 RF-8, Spec 008 RF-12)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('hangs up the dialled leg when the device never answers (Spec 017 RF-8)', async () => {
    const { service, callControl } = harness();

    const pending = service.bridgeCallerToUserDevice(CALLER_LEG, USER, {
      answerTimeoutMs: 1_000,
    });
    await jest.advanceTimersByTimeAsync(1_010);

    await expect(pending).resolves.toEqual({
      bridged: false,
      reason: 'device_unanswered',
    });
    // The caller goes to the mailbox, so the phone must stop ringing.
    expect(callControl.hangupCall).toHaveBeenCalledWith(DEVICE_LEG);
  });

  it('hangs up the device leg when the bridge is refused', async () => {
    const { service, callControl } = harness();
    callControl.bridgeCall.mockResolvedValue(false);

    const pending = service.bridgeCallerToUserDevice(CALLER_LEG, USER);
    await jest.advanceTimersByTimeAsync(0);
    await service.notifyDeviceLegAnswered(DEVICE_LEG);

    await expect(pending).resolves.toEqual({
      bridged: false,
      reason: 'telnyx_rejected',
    });
    expect(callControl.hangupCall).toHaveBeenCalledWith(DEVICE_LEG);
  });

  it('records the user hangup before ending the caller leg (Spec 008 RF-12)', async () => {
    const { service, callControl, activeCall } = harness();

    const pending = service.bridgeCallerToUserDevice(CALLER_LEG, USER);
    await jest.advanceTimersByTimeAsync(0);
    await service.notifyDeviceLegAnswered(DEVICE_LEG);
    await expect(pending).resolves.toEqual({ bridged: true });

    await expect(service.notifyDeviceLegHangup(DEVICE_LEG)).resolves.toBe(true);

    expect(activeCall.finalizeUserHangup).toHaveBeenCalledWith(CALLER_LEG);
    expect(callControl.hangupCall).toHaveBeenCalledWith(CALLER_LEG);
  });

  it('does not dial an expired credential (Spec 003 RF-12)', async () => {
    const { service, prisma, callControl } = harness();
    prisma.telephonyTokenLog.findFirst.mockResolvedValue(null);

    await expect(service.bridgeCallerToUserDevice(CALLER_LEG, USER)).resolves.toEqual({
      bridged: false,
      reason: 'no_registered_leg',
    });

    expect(prisma.telephonyTokenLog.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ expires_at: { gt: expect.any(Date) } }),
      }),
    );
    expect(callControl.dialSipEndpoint).not.toHaveBeenCalled();
  });

  it('reports no registered leg without dialling (Spec 014 RF-10)', async () => {
    const { service, prisma, callControl } = harness();
    prisma.telephonyTokenLog.findFirst.mockResolvedValue(null);

    await expect(service.bridgeCallerToUserDevice(CALLER_LEG, USER)).resolves.toEqual({
      bridged: false,
      reason: 'no_registered_leg',
    });
    expect(callControl.dialSipEndpoint).not.toHaveBeenCalled();
  });

  it('settles the wait and leaves the caller alive when the device leg drops while ringing', async () => {
    const { service, callControl, activeCall } = harness();

    const pending = service.bridgeCallerToUserDevice(CALLER_LEG, USER, {
      answerTimeoutMs: 30_000,
    });
    await jest.advanceTimersByTimeAsync(0);
    await service.notifyDeviceLegHangup(DEVICE_LEG);

    await expect(pending).resolves.toEqual({
      bridged: false,
      reason: 'device_unanswered',
    });
    // The leg is already gone, and the caller is still on the line for the
    // mailbox, so neither of them is hung up here.
    expect(callControl.hangupCall).not.toHaveBeenCalled();
    expect(activeCall.finalizeUserHangup).not.toHaveBeenCalled();
  });

  it('never fires the answer watchdog after the device leg already ended', async () => {
    const { service, callControl } = harness();

    const pending = service.bridgeCallerToUserDevice(CALLER_LEG, USER, {
      answerTimeoutMs: 30_000,
    });
    await jest.advanceTimersByTimeAsync(0);
    await service.notifyDeviceLegHangup(DEVICE_LEG);
    await pending;

    callControl.hangupCall.mockClear();
    // Well past the old deadline: the settled wait must not come back to life.
    await jest.advanceTimersByTimeAsync(60_000);

    expect(callControl.hangupCall).not.toHaveBeenCalled();
  });

  it('reports a caller hangup instead of waiting for the dial to time out', async () => {
    const { service } = harness();

    const pending = service.bridgeCallerToUserDevice(CALLER_LEG, USER, {
      answerTimeoutMs: 30_000,
    });
    await jest.advanceTimersByTimeAsync(0);
    await service.endRingingDeviceLeg(CALLER_LEG);

    await expect(pending).resolves.toEqual({
      bridged: false,
      reason: 'caller_hangup',
    });
  });
});
