import type { ActiveCallTakeoverPayload } from '../../modules/telecom/call-intent';
import type { TelecomCallEvent, TelecomCallPort } from '../../modules/telecom/telecom-call-port';
import { TakeoverCoordinator, type TakeoverCoordinatorDeps } from './takeover-coordinator';

const CALL_ID = 'v3:takeover-1';
const CALLER = '+51987654343';

function offer(callControlId = CALL_ID): ActiveCallTakeoverPayload {
  return { callControlId, callerNumber: CALLER, startedAtMs: 1234 };
}

function fakeTelecom(present = true) {
  const listeners: Record<string, ((event: TelecomCallEvent) => void)[]> = {};

  const port: TelecomCallPort = {
    canPresentSystemCall: jest.fn(async () => present),
    presentIncomingCall: jest.fn(async () => present),
    dismissIncomingCall: jest.fn(async () => undefined),
    answerIncomingCall: jest.fn(async () => undefined),
    consumeLaunchOffer: jest.fn(async () => null),
    consumeLaunchVoicemail: jest.fn(async () => null),
    endCall: jest.fn(async () => undefined),
    addListener: jest.fn((event, listener) => {
      (listeners[event] ??= []).push(listener);
      return () => {
        listeners[event] = (listeners[event] ?? []).filter((entry) => entry !== listener);
      };
    }),
  };

  return {
    port,
    emit(event: string, value: TelecomCallEvent) {
      for (const listener of listeners[event] ?? []) {
        listener(value);
      }
    },
    listenerCount(event: string) {
      return (listeners[event] ?? []).length;
    },
  };
}

function harness(options: { present?: boolean; session?: boolean } = {}) {
  const telecom = fakeTelecom(options.present ?? true);
  const deps: TakeoverCoordinatorDeps = {
    telecom: telecom.port,
    getSession: jest.fn(() => (options.session === false ? null : { accessToken: 'access' })),
    declineCall: jest.fn().mockResolvedValue(undefined),
    sendToVoicemail: jest.fn().mockResolvedValue(undefined),
    resolveExceptionMode: jest.fn(async () => null),
    showOverlay: jest.fn(),
    hideSurface: jest.fn(),
    startConversation: jest.fn(),
  };
  const coordinator = new TakeoverCoordinator(deps);
  return { coordinator, deps, telecom };
}

describe('TakeoverCoordinator (Spec 014 Task 4, RF-1, RF-2, RF-11, RF-12, RF-13, RF-14)', () => {
  describe('presentation (RF-1, RF-2, RF-11)', () => {
    it('presents the system call screen when available', async () => {
      const { coordinator, deps, telecom } = harness();

      await coordinator.presentOffer(offer());

      expect(telecom.port.presentIncomingCall).toHaveBeenCalledWith(offer());
      expect(deps.showOverlay).not.toHaveBeenCalled();
    });

    it('falls back to the in-app overlay when the system screen is unavailable (RF-11)', async () => {
      const { coordinator, deps } = harness({ present: false });

      await coordinator.presentOffer(offer());

      expect(deps.showOverlay).toHaveBeenCalledWith(offer());
    });

    it('falls back to the overlay when presentation throws (RF-11)', async () => {
      const { coordinator, deps, telecom } = harness();
      (telecom.port.presentIncomingCall as jest.Mock).mockRejectedValue(new Error('telecom busy'));

      await expect(coordinator.presentOffer(offer())).resolves.toBeUndefined();
      expect(deps.showOverlay).toHaveBeenCalledWith(offer());
    });

    it('presents nothing when signed out (RF-14)', async () => {
      const { coordinator, deps, telecom } = harness({ session: false });

      await coordinator.presentOffer(offer());

      expect(telecom.port.presentIncomingCall).not.toHaveBeenCalled();
      expect(deps.showOverlay).not.toHaveBeenCalled();
    });

    it('adopts a notification offer without creating a second native call', () => {
      const { coordinator, deps, telecom } = harness();

      coordinator.adoptOffer(offer());

      expect(deps.showOverlay).toHaveBeenCalledWith(offer());
      expect(telecom.port.presentIncomingCall).not.toHaveBeenCalled();
    });

    it('ignores a notification offer for a second call while one is live (RF-12)', async () => {
      const { coordinator, deps } = harness({ present: false });
      await coordinator.presentOffer(offer('call-a'));

      coordinator.adoptOffer(offer('call-b'));

      expect(deps.showOverlay).toHaveBeenCalledTimes(1);
    });

    it('does not adopt a call that was already handled (RF-13)', async () => {
      const { coordinator, deps } = harness({ present: false });
      await coordinator.presentOffer(offer());
      await coordinator.answer();

      coordinator.adoptOffer(offer());

      expect(deps.showOverlay).toHaveBeenCalledTimes(1);
    });
  });

  describe('one surface per call (RF-12, RF-13)', () => {
    it('ignores a second offer while one is being presented', async () => {
      const { coordinator, deps } = harness();

      await coordinator.presentOffer(offer('call-a'));
      await coordinator.presentOffer(offer('call-b'));

      expect(deps.showOverlay).toHaveBeenCalledTimes(0);
    });

    it('ignores a duplicate of a call delivered over both transports', async () => {
      const { coordinator, deps } = harness({ present: false });

      await coordinator.presentOffer(offer());
      await coordinator.presentOffer(offer());

      expect(deps.showOverlay).toHaveBeenCalledTimes(1);
    });

    it('ignores a late duplicate after the call was answered', async () => {
      const { coordinator, deps } = harness({ present: false });

      await coordinator.presentOffer(offer());
      await coordinator.answer();
      await coordinator.presentOffer(offer());

      expect(deps.startConversation).toHaveBeenCalledTimes(1);
      expect(deps.showOverlay).toHaveBeenCalledTimes(1);
    });
  });

  describe('answer (RF-4, RF-13)', () => {
    it('dismisses the screen and starts the conversation once', async () => {
      const { coordinator, deps, telecom } = harness({ present: false });
      await coordinator.presentOffer(offer());

      await coordinator.answer();
      await coordinator.answer();

      expect(telecom.port.dismissIncomingCall).toHaveBeenCalledWith(CALL_ID);
      expect(deps.startConversation).toHaveBeenCalledTimes(1);
    });

    it('shows the connecting screen before the native dismissal resolves', async () => {
      const { coordinator, deps, telecom } = harness({ present: false });
      let release!: () => void;
      (telecom.port.dismissIncomingCall as jest.Mock).mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      await coordinator.presentOffer(offer());

      const answering = coordinator.answer();

      // Spec 009 RF-22: the offer is replaced by the connecting screen, not by
      // the shell while the native dismissal is still in flight.
      expect(deps.startConversation).toHaveBeenCalledWith(offer());
      release();
      await answering;
      expect(telecom.port.dismissIncomingCall).toHaveBeenCalledWith(CALL_ID);
    });

    it('starts the conversation when the user answers on the system screen', async () => {
      const { coordinator, deps, telecom } = harness();
      coordinator.attach();
      await coordinator.presentOffer(offer());

      telecom.emit('answered', { callControlId: CALL_ID });
      await Promise.resolve();

      expect(deps.startConversation).toHaveBeenCalledWith(offer());
    });

    it('ignores an answer for a call it does not know', async () => {
      const { coordinator, deps, telecom } = harness();
      coordinator.attach();
      await coordinator.presentOffer(offer());

      telecom.emit('answered', { callControlId: 'other' });
      await Promise.resolve();

      expect(deps.startConversation).not.toHaveBeenCalled();
    });
  });

  describe('decline (RF-7)', () => {
    it('hides the surface, dismisses the screen, and declines server-side', async () => {
      const { coordinator, deps, telecom } = harness({ present: false });
      await coordinator.presentOffer(offer());

      await coordinator.decline();

      expect(deps.hideSurface).toHaveBeenCalledTimes(1);
      expect(telecom.port.dismissIncomingCall).toHaveBeenCalledWith(CALL_ID);
      expect(deps.declineCall).toHaveBeenCalledWith('access', CALL_ID);
    });

    it('declines when the user rejects on the system screen', async () => {
      const { coordinator, deps, telecom } = harness();
      coordinator.attach();
      await coordinator.presentOffer(offer());

      telecom.emit('declined', { callControlId: CALL_ID });
      await Promise.resolve();

      expect(deps.declineCall).toHaveBeenCalledWith('access', CALL_ID);
    });
  });

  describe('temporary exception presentation (Spec 020 RF-3, RF-4)', () => {
    it('flags the offer as a direct ring while a DIRECT_RING window is in force', async () => {
      const { coordinator, deps } = harness({ present: false });
      (deps.resolveExceptionMode as jest.Mock).mockResolvedValue('DIRECT_RING');

      await coordinator.presentOffer(offer());

      expect(deps.showOverlay).toHaveBeenCalledWith(
        expect.objectContaining({ callControlId: CALL_ID, directRing: true }),
      );
    });

    it('keeps the screening surface in BASIC_SCREENING, which never blocks (RF-4)', async () => {
      const { coordinator, deps } = harness({ present: false });
      (deps.resolveExceptionMode as jest.Mock).mockResolvedValue('BASIC_SCREENING');

      await coordinator.presentOffer(offer());

      expect(deps.showOverlay).toHaveBeenCalledWith(
        expect.not.objectContaining({ directRing: true }),
      );
    });

    it('leaves the offer untouched when the window lookup fails', async () => {
      const { coordinator, deps } = harness({ present: false });
      (deps.resolveExceptionMode as jest.Mock).mockRejectedValue(new Error('db down'));

      await coordinator.presentOffer(offer());

      expect(deps.showOverlay).toHaveBeenCalledWith(
        expect.not.objectContaining({ directRing: true }),
      );
    });
  });

  describe('mailbox handoff (Spec 019 RF-3)', () => {    it('clears the surface and sends the call to voicemail instead of declining', async () => {
      const { coordinator, deps, telecom } = harness({ present: false });
      await coordinator.presentOffer(offer());

      await coordinator.voicemail();

      expect(deps.hideSurface).toHaveBeenCalledTimes(1);
      expect(telecom.port.dismissIncomingCall).toHaveBeenCalledWith(CALL_ID);
      expect(deps.sendToVoicemail).toHaveBeenCalledWith('access', CALL_ID);
      expect(deps.declineCall).not.toHaveBeenCalled();
      expect(deps.startConversation).not.toHaveBeenCalled();
    });

    it('is a no-op once the offer is gone, so a late tap cannot reach the backend', async () => {
      const { coordinator, deps } = harness({ present: false });

      await coordinator.voicemail();

      expect(deps.sendToVoicemail).not.toHaveBeenCalled();
    });
  });

  describe('settlement on timeout or caller hangup (RF-8, RF-9)', () => {
    it('hides the surface without declining when the caller hangs up', async () => {
      const { coordinator, deps, telecom } = harness();
      coordinator.attach();
      await coordinator.presentOffer(offer());

      telecom.emit('disconnected', { callControlId: CALL_ID });

      expect(deps.hideSurface).toHaveBeenCalledTimes(1);
      expect(deps.declineCall).not.toHaveBeenCalled();
    });

    it('settle() clears the surface and does not decline (backend already settled)', async () => {
      const { coordinator, deps } = harness({ present: false });
      await coordinator.presentOffer(offer());

      coordinator.settle();

      expect(deps.hideSurface).toHaveBeenCalledTimes(1);
      expect(deps.declineCall).not.toHaveBeenCalled();
      expect(coordinator.currentOffer).toBeNull();
    });

    it('dismisses the surface at the offer deadline even without a frame (Spec 009 RF-8)', async () => {
      jest.useFakeTimers();
      try {
        const { coordinator, deps } = harness({ present: false });
        await coordinator.presentOffer({ ...offer(), deadlineAtMs: Date.now() + 1_000 });

        expect(deps.hideSurface).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1_010);

        expect(deps.hideSurface).toHaveBeenCalledTimes(1);
        expect(coordinator.currentOffer).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    it('re-arms the dismissal timer when the backend extends the offer (Spec 009 RF-8)', async () => {
      jest.useFakeTimers();
      try {
        const { coordinator, deps } = harness({ present: false });
        await coordinator.presentOffer({ ...offer(), deadlineAtMs: Date.now() + 1_000 });

        coordinator.extendOffer(CALL_ID, Date.now() + 5_000);
        await jest.advanceTimersByTimeAsync(1_100);
        expect(deps.hideSurface).not.toHaveBeenCalled();

        await jest.advanceTimersByTimeAsync(4_000);
        expect(deps.hideSurface).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('withdraw(callId) dismisses only the matching offer (Spec 014 RF-9)', async () => {
      const { coordinator, deps } = harness({ present: false });
      await coordinator.presentOffer(offer());

      coordinator.withdraw('some-other-call');
      expect(deps.hideSurface).not.toHaveBeenCalled();

      coordinator.withdraw(CALL_ID);
      expect(deps.hideSurface).toHaveBeenCalledTimes(1);
      expect(coordinator.currentOffer).toBeNull();
    });
  });

  describe('teardown', () => {
    it('detaches every platform listener', () => {
      const { coordinator, telecom } = harness();

      coordinator.attach();
      expect(telecom.listenerCount('answered')).toBe(1);

      coordinator.detach();
      expect(telecom.listenerCount('answered')).toBe(0);
      expect(telecom.listenerCount('declined')).toBe(0);
      expect(telecom.listenerCount('disconnected')).toBe(0);
    });
  });
});
