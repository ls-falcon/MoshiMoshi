import { BuildTakeoverPushPayload, TakeoverNotificationService } from './takeover-notification.service';

const CALL_ID = 'v3:takeover-1';
const USER = 7;
const CALLER = '+51987654343';

function harness() {
  const signalPort = { emitTakeoverAvailable: jest.fn().mockResolvedValue(true) };
  const pushPort = { dispatchHighPriority: jest.fn().mockResolvedValue(true) };

  const service = new TakeoverNotificationService(signalPort, pushPort);
  return { service, signalPort, pushPort };
}

describe('TakeoverNotificationService (Spec 008 RF-1)', () => {
  describe('both channels (RF-1)', () => {
    it('emits the realtime signal and dispatches the push', async () => {
      const { service, signalPort, pushPort } = harness();

      const result = await service.notifyTakeoverAvailable({
        callControlId: CALL_ID,
        userId: USER,
        callerNumber: CALLER,
        startedAtMs: 1_700_000_000_000,
      });

      expect(result.signalled).toBe(true);
      expect(result.pushed).toBe(true);
      expect(signalPort.emitTakeoverAvailable).toHaveBeenCalledWith(
        expect.objectContaining({ callControlId: CALL_ID, userId: USER, callerNumber: CALLER }),
      );
      expect(pushPort.dispatchHighPriority).toHaveBeenCalledTimes(1);
      // The recipient is addressed by userId; the device token is server-side
      // state (Spec 009 RF-16), so it is never part of the wire payload.
      expect(pushPort.dispatchHighPriority).toHaveBeenCalledWith(
        USER,
        expect.objectContaining({ data: expect.objectContaining({ callControlId: CALL_ID }) }),
      );
    });

    it('signals the connected client within 50 ms (task Done when)', async () => {
      const { service, signalPort } = harness();

      const started = Date.now();
      await service.notifyTakeoverAvailable({
        callControlId: CALL_ID,
        userId: USER,
        callerNumber: CALLER,
        startedAtMs: Date.now(),
      });

      expect(signalPort.emitTakeoverAvailable).toHaveBeenCalled();
      expect(Date.now() - started).toBeLessThan(50);
    });

    it('reports signalled=false when no client is connected', async () => {
      // The foreground fast path failing must not cost the background path; a
      // locked device has no socket, and that is exactly when push matters.
      const { service, signalPort, pushPort } = harness();
      signalPort.emitTakeoverAvailable.mockResolvedValue(false);

      const result = await service.notifyTakeoverAvailable({
        callControlId: CALL_ID,
        userId: USER,
        callerNumber: CALLER,
        startedAtMs: Date.now(),
      });

      expect(result.signalled).toBe(false);
      expect(result.pushed).toBe(true);
      expect(pushPort.dispatchHighPriority).toHaveBeenCalled();
    });

    it('reports signalled=false and still pushes when the channel throws', async () => {
      const { service, signalPort, pushPort } = harness();
      signalPort.emitTakeoverAvailable.mockRejectedValue(new Error('socket gone'));

      const result = await service.notifyTakeoverAvailable({
        callControlId: CALL_ID,
        userId: USER,
        callerNumber: CALLER,
        startedAtMs: Date.now(),
      });

      expect(result.signalled).toBe(false);
      expect(result.pushed).toBe(true);
      expect(pushPort.dispatchHighPriority).toHaveBeenCalled();
    });

    it('still signals when the push dispatch fails', async () => {
      const { service, pushPort } = harness();
      pushPort.dispatchHighPriority.mockResolvedValue(false);

      const result = await service.notifyTakeoverAvailable({
        callControlId: CALL_ID,
        userId: USER,
        callerNumber: CALLER,
        startedAtMs: Date.now(),
      });

      expect(result.signalled).toBe(true);
      expect(result.pushed).toBe(false);
    });

    it('never throws for a missing caller id (RF-7)', async () => {
      const { service } = harness();

      await expect(
        service.notifyTakeoverAvailable({
          callControlId: CALL_ID,
          userId: USER,
          callerNumber: '',
          startedAtMs: Date.now(),
        }),
      ).resolves.toMatchObject({ signalled: true });
    });
  });

  describe('FCM payload (RF-1)', () => {
    it('uses high priority so a locked device wakes immediately', () => {
      const payload = BuildTakeoverPushPayload();

      expect(payload.android.priority).toBe('high');
    });

    it('uses TTL zero so a stale takeover cannot surface later', () => {
      // A prompt for a call that ended ten minutes ago is worse than none: it
      // would offer the user a call that no longer exists.
      const payload = BuildTakeoverPushPayload();

      expect(payload.android.ttl).toBe(0);
    });

    it('carries only data, no notification block', () => {
      // The app renders its own full-screen intent; letting FCM draw a
      // notification would compete with it.
      const payload = BuildTakeoverPushPayload();

      expect('notification' in payload).toBe(false);
    });

    it('includes the caller id, number and start time', () => {
      const payload = BuildTakeoverPushPayload({
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 1234,
      });

      expect(payload.data).toEqual({
        type: 'active_call_takeover',
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 1234,
        deadlineAt: 1234 + 15_000,
        actions: { answer: 'answer', decline: 'decline' },
      });
    });

    it('carries the caller identity as JSON because FCM data is string-only (Spec 016 RF-7)', () => {
      const identity = {
        carrier: 'Claro',
        lineType: 'MOBILE' as const,
        riskScore: 55,
        riskLevel: 'MEDIUM' as const,
      };

      const payload = BuildTakeoverPushPayload({
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 1234,
        callerIdentity: identity,
      });

      expect(payload.data.callerIdentity).toBe(JSON.stringify(identity));
    });

    it('never carries the master API key (RF-4)', () => {
      const serialized = JSON.stringify(BuildTakeoverPushPayload());

      expect(serialized.toLowerCase()).not.toContain('apikey');
      expect(serialized.toLowerCase()).not.toContain('secret');
    });

    it('is dispatchable as a plain data message', () => {
      const payload = BuildTakeoverPushPayload();

      expect(payload.data.type).toBe('active_call_takeover');
    });

    it('carries exactly one Answer and one Decline action (RF-10)', () => {
      const payload = BuildTakeoverPushPayload();

      expect(Object.keys(payload.data.actions).sort()).toEqual(['answer', 'decline']);
    });

    it('carries the offer deadline and no credential material (Spec 009 RF-8)', () => {
      const payload = BuildTakeoverPushPayload({
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 1_000,
        deadlineAtMs: 16_000,
      });

      expect(payload.data.deadlineAt).toBe(16_000);
      const serialized = JSON.stringify(payload).toLowerCase();
      expect(serialized).not.toContain('token');
      expect(serialized).not.toContain('secret');
    });

    it('derives the deadline from the offer window when none is supplied (RF-24)', () => {
      const payload = BuildTakeoverPushPayload({ startedAtMs: 5_000 });

      expect(payload.data.deadlineAt).toBe(5_000 + 15_000);
    });

    it('dispatches within the 2-second budget from the human verdict (RF-23)', async () => {
      const { service, pushPort } = harness();

      const started = Date.now();
      await service.notifyTakeoverAvailable({
        callControlId: CALL_ID,
        userId: USER,
        callerNumber: CALLER,
        startedAtMs: Date.now(),
      });

      expect(pushPort.dispatchHighPriority).toHaveBeenCalled();
      expect(Date.now() - started).toBeLessThan(2000);
    });
  });

  describe('idempotency (RF-1)', () => {
    it('does not notify the same call twice', async () => {
      const { service, signalPort } = harness();
      const event = {
        callControlId: CALL_ID,
        userId: USER,
        callerNumber: CALLER,
        startedAtMs: Date.now(),
      };

      await service.notifyTakeoverAvailable(event);
      await service.notifyTakeoverAvailable(event);

      expect(signalPort.emitTakeoverAvailable).toHaveBeenCalledTimes(1);
    });

    it('notifies again once the call is cleared, for a later call', async () => {
      const { service, signalPort } = harness();
      const event = {
        callControlId: CALL_ID,
        userId: USER,
        callerNumber: CALLER,
        startedAtMs: Date.now(),
      };

      await service.notifyTakeoverAvailable(event);
      service.clearTakeover(CALL_ID);
      await service.notifyTakeoverAvailable(event);

      expect(signalPort.emitTakeoverAvailable).toHaveBeenCalledTimes(2);
    });
  });
});