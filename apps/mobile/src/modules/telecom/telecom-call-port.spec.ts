import {
  createNativeTelecomCallPort,
  createSystemTakeoverLauncher,
  createUnavailableTelecomCallPort,
  resolveTelecomCallPort,
  type TelecomCallEvent,
  type TelecomCallEventListener,
} from './telecom-call-port';

const CALL_ID = 'v3:takeover-1';
const CALLER = '+51987654343';

const payload = { callControlId: CALL_ID, callerNumber: CALLER, startedAtMs: 1234 };

function fakeNativeModule() {
  const listeners = new Map<string, TelecomCallEventListener>();
  const removeSpy = jest.fn();

  return {
    module: {
      canPresentSystemCall: jest.fn().mockResolvedValue(true),
      presentIncomingCall: jest.fn().mockResolvedValue(true),
      dismissIncomingCall: jest.fn().mockResolvedValue(undefined),
      answerIncomingCall: jest.fn().mockResolvedValue(undefined),
      consumeLaunchOffer: jest.fn().mockResolvedValue(null),
      consumeLaunchVoicemail: jest.fn().mockResolvedValue(null),
      endCall: jest.fn().mockResolvedValue(undefined),
      addListener: jest.fn((event: string, listener: TelecomCallEventListener) => {
        listeners.set(event, listener);
        return { remove: removeSpy };
      }),
    },
    removeSpy,
    emit(event: string, value: TelecomCallEvent) {
      listeners.get(event)?.(value);
    },
  };
}

describe('telecom call port (Spec 014 Task 2)', () => {
  describe('no native module (RF-11)', () => {
    it('reports the system call screen as not presentable', async () => {
      const port = resolveTelecomCallPort(null);

      await expect(port.canPresentSystemCall()).resolves.toBe(false);
    });

    it('does not present a call and never throws', async () => {
      const port = createUnavailableTelecomCallPort();

      await expect(port.presentIncomingCall(payload)).resolves.toBe(false);
      await expect(port.dismissIncomingCall(CALL_ID)).resolves.toBeUndefined();
      await expect(port.answerIncomingCall(CALL_ID)).resolves.toBeUndefined();
      await expect(port.consumeLaunchOffer()).resolves.toBeNull();
      await expect(port.consumeLaunchVoicemail()).resolves.toBeNull();
      await expect(port.endCall()).resolves.toBeUndefined();
    });

    it('returns a no-op unsubscribe that can be called safely', () => {
      const port = createUnavailableTelecomCallPort();
      const unsubscribe = port.addListener('answered', jest.fn());

      expect(() => unsubscribe()).not.toThrow();
    });
  });

  describe('with the native module', () => {
    it('checks capability through the native module', async () => {
      const { module } = fakeNativeModule();
      const port = createNativeTelecomCallPort(module);

      await expect(port.canPresentSystemCall()).resolves.toBe(true);
      expect(module.canPresentSystemCall).toHaveBeenCalledTimes(1);
    });

    it('projects the takeover payload onto the native arguments', async () => {
      const { module } = fakeNativeModule();
      const port = createNativeTelecomCallPort(module);

      await port.presentIncomingCall(payload);

      expect(module.presentIncomingCall).toHaveBeenCalledWith(
        CALL_ID,
        CALLER,
        1234,
        null,
        null,
        null,
      );
    });

    it('carries the screening context to the native presenter (Spec 018, 016, 009)', async () => {
      const { module } = fakeNativeModule();
      const port = createNativeTelecomCallPort(module);

      await port.presentIncomingCall({
        ...payload,
        nameMatch: 'MATCH',
        callerIdentity: {
          carrier: 'Movistar Perú',
          lineType: 'MOBILE',
          riskScore: 12,
          riskLevel: 'LOW',
        },
        deadlineAtMs: 99_999,
      });

      expect(module.presentIncomingCall).toHaveBeenCalledWith(
        CALL_ID,
        CALLER,
        1234,
        'MATCH',
        JSON.stringify({
          carrier: 'Movistar Perú',
          lineType: 'MOBILE',
          riskScore: 12,
          riskLevel: 'LOW',
        }),
        99_999,
      );
    });

    it('passes dismissal and hangup through to the native module', async () => {
      const { module } = fakeNativeModule();
      const port = createNativeTelecomCallPort(module);

      await port.dismissIncomingCall(CALL_ID);
      await port.endCall();

      expect(module.dismissIncomingCall).toHaveBeenCalledWith(CALL_ID);
      expect(module.endCall).toHaveBeenCalledTimes(1);
    });

    it('answers the native connection and returns the notification offer', async () => {
      const { module } = fakeNativeModule();
      const launched = {
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 1234,
        autoAnswer: true,
      };
      module.consumeLaunchOffer.mockResolvedValue(launched);
      const port = createNativeTelecomCallPort(module);

      await port.answerIncomingCall(CALL_ID);
      await expect(port.consumeLaunchOffer()).resolves.toEqual(launched);

      expect(module.answerIncomingCall).toHaveBeenCalledWith(CALL_ID);
    });

    it('rebuilds the screening context from the launch intent (Spec 018, 016, 009)', async () => {
      const { module } = fakeNativeModule();
      module.consumeLaunchOffer.mockResolvedValue({
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 1234,
        autoAnswer: false,
        nameMatch: 'MATCH',
        callerIdentity: JSON.stringify({
          carrier: 'Claro Perú',
          lineType: 'MOBILE',
          riskScore: 3,
          riskLevel: 'LOW',
        }),
        deadlineAtMs: 55_000,
      });
      const port = createNativeTelecomCallPort(module);

      await expect(port.consumeLaunchOffer()).resolves.toEqual({
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 1234,
        autoAnswer: false,
        nameMatch: 'MATCH',
        callerIdentity: {
          carrier: 'Claro Perú',
          lineType: 'MOBILE',
          riskScore: 3,
          riskLevel: 'LOW',
        },
        deadlineAtMs: 55_000,
      });
    });

    it('marks a whitelisted launch offer so the plain surface opens (Spec 017 RF-17)', async () => {
      const { module } = fakeNativeModule();
      module.consumeLaunchOffer.mockResolvedValue({
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 1234,
        autoAnswer: false,
        directRing: true,
      });
      const port = createNativeTelecomCallPort(module);

      await expect(port.consumeLaunchOffer()).resolves.toEqual({
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 1234,
        autoAnswer: false,
        directRing: true,
      });
    });

    it('drops a malformed identity instead of failing the launch', async () => {      const { module } = fakeNativeModule();
      module.consumeLaunchOffer.mockResolvedValue({
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 1234,
        autoAnswer: false,
        nameMatch: 'MAYBE',
        callerIdentity: 'not-json',
      });
      const port = createNativeTelecomCallPort(module);

      await expect(port.consumeLaunchOffer()).resolves.toEqual({
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 1234,
        autoAnswer: false,
      });
    });

    it('forwards platform call events to the subscriber', () => {      const { module, emit } = fakeNativeModule();
      const port = createNativeTelecomCallPort(module);
      const listener = jest.fn();

      port.addListener('answered', listener);
      emit('answered', { callControlId: CALL_ID });

      expect(listener).toHaveBeenCalledWith({ callControlId: CALL_ID });
    });

    it('removes the native subscription on unsubscribe', () => {
      const { module, removeSpy } = fakeNativeModule();
      const port = createNativeTelecomCallPort(module);

      const unsubscribe = port.addListener('declined', jest.fn());
      unsubscribe();

      expect(removeSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('takeover launcher adapter (RF-1, RF-11)', () => {
    it('uses the system screen and never touches the fallback when presentable', async () => {
      const fallbackLaunch = jest.fn();
      const port = createNativeTelecomCallPort(fakeNativeModule().module);
      const launcher = createSystemTakeoverLauncher(port, {
        launchTakeoverScreen: fallbackLaunch,
      });

      await launcher.launchTakeoverScreen(payload);

      expect(fallbackLaunch).not.toHaveBeenCalled();
    });

    it('falls back when the system screen cannot be presented', async () => {
      const fallbackLaunch = jest.fn().mockResolvedValue(undefined);
      const port = createUnavailableTelecomCallPort();
      const launcher = createSystemTakeoverLauncher(port, {
        launchTakeoverScreen: fallbackLaunch,
      });

      await launcher.launchTakeoverScreen(payload);

      expect(fallbackLaunch).toHaveBeenCalledWith(payload);
    });

    it('falls back without throwing when presentation rejects', async () => {
      const fallbackLaunch = jest.fn().mockResolvedValue(undefined);
      const { module } = fakeNativeModule();
      module.presentIncomingCall.mockRejectedValue(new Error('telecom busy'));
      const port = createNativeTelecomCallPort(module);
      const launcher = createSystemTakeoverLauncher(port, {
        launchTakeoverScreen: fallbackLaunch,
      });

      await expect(launcher.launchTakeoverScreen(payload)).resolves.toBeUndefined();
      expect(fallbackLaunch).toHaveBeenCalledWith(payload);
    });

    it('never throws when there is no fallback and presentation fails', async () => {
      const launcher = createSystemTakeoverLauncher(createUnavailableTelecomCallPort());

      await expect(launcher.launchTakeoverScreen(payload)).resolves.toBeUndefined();
    });
  });
});
