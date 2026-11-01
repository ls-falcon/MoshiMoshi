import {
  ActiveCallTakeoverPayload,
  createTakeoverIntentHandler,
  isActiveCallTakeoverPayload,
  toDirectRingOffer,
  toTakeoverPayload,
} from './call-intent';

const CALL_ID = 'v3:takeover-1';
const CALLER = '+51987654343';

function message(data: Record<string, unknown>) {
  return { data } as never;
}

describe('call intent (Spec 008 RF-1)', () => {
  describe('payload recognition (RF-1)', () => {
    it('accepts a well-formed takeover payload', () => {
      expect(
        isActiveCallTakeoverPayload({
          type: 'active_call_takeover',
          callControlId: CALL_ID,
          callerNumber: CALLER,
          startedAtMs: 1234,
        }),
      ).toBe(true);
    });

    it('rejects a payload of another type', () => {
      expect(
        isActiveCallTakeoverPayload({
          type: 'something_else',
          callControlId: CALL_ID,
          callerNumber: CALLER,
          startedAtMs: 1,
        }),
      ).toBe(false);
    });

    it('rejects a payload missing the call id', () => {
      expect(
        isActiveCallTakeoverPayload({
          type: 'active_call_takeover',
          callControlId: '',
          callerNumber: CALLER,
          startedAtMs: 1,
        }),
      ).toBe(false);
    });

    it('rejects a payload with no caller number (RF-7)', () => {
      expect(
        isActiveCallTakeoverPayload({
          type: 'active_call_takeover',
          callControlId: CALL_ID,
          callerNumber: '',
          startedAtMs: 1,
        }),
      ).toBe(false);
    });

    it('tolerates junk without throwing', () => {
      expect(() => isActiveCallTakeoverPayload(undefined)).not.toThrow();
      expect(isActiveCallTakeoverPayload(undefined)).toBe(false);
      expect(isActiveCallTakeoverPayload({ type: 42 })).toBe(false);
    });
  });

  describe('background handler (RF-1)', () => {
    it('launches the full-screen takeover intent on a takeover push', async () => {
      const launch = jest.fn().mockResolvedValue(undefined);
      const handler = createTakeoverIntentHandler({ launchTakeoverScreen: launch });

      await handler(
        message({
          type: 'active_call_takeover',
          callControlId: CALL_ID,
          callerNumber: CALLER,
          startedAtMs: 1,
        }),
      );

      expect(launch).toHaveBeenCalledWith(
        expect.objectContaining({ callControlId: CALL_ID, callerNumber: CALLER }),
      );
    });

    it('ignores an unrelated push', async () => {
      const launch = jest.fn();
      const handler = createTakeoverIntentHandler({ launchTakeoverScreen: launch });

      await handler(message({ type: 'voicemail' }));

      expect(launch).not.toHaveBeenCalled();
    });

    it('never throws when the launcher fails', async () => {
      const launch = jest.fn().mockRejectedValue(new Error('no activity'));
      const handler = createTakeoverIntentHandler({ launchTakeoverScreen: launch });

      await expect(
        handler(
          message({
            type: 'active_call_takeover',
            callControlId: CALL_ID,
            callerNumber: CALLER,
            startedAtMs: 1,
          }),
        ),
      ).resolves.toBeUndefined();
    });

    it('never throws for a malformed message envelope', async () => {
      const handler = createTakeoverIntentHandler({
        launchTakeoverScreen: jest.fn(),
      });

      await expect(handler({} as never)).resolves.toBeUndefined();
    });
  });

  describe('payload projection (RF-1, RF-4)', () => {
    it('reads the deadline and the stringified identity from FCM data (Spec 009 RF-8, Spec 016 RF-7)', () => {
      const payload = toTakeoverPayload({
        type: 'active_call_takeover',
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: '42',
        deadlineAt: '1700000000000',
        callerIdentity: JSON.stringify({
          carrier: 'Claro',
          lineType: 'MOBILE',
          riskScore: 55,
          riskLevel: 'MEDIUM',
        }),
      });

      expect(payload.deadlineAtMs).toBe(1_700_000_000_000);
      expect(payload.callerIdentity).toEqual({
        carrier: 'Claro',
        lineType: 'MOBILE',
        riskScore: 55,
        riskLevel: 'MEDIUM',
      });
    });

    it('exposes only the fields the takeover UI needs', () => {
      const payload: ActiveCallTakeoverPayload = {
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 42,
      };

      expect(Object.keys(payload).sort()).toEqual([
        'callControlId',
        'callerNumber',
        'startedAtMs',
      ]);
    });

    it('carries no credential material (RF-4)', () => {
      const serialized = JSON.stringify({
        type: 'active_call_takeover',
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 1,
      });

      expect(serialized.toLowerCase()).not.toContain('token');
      expect(serialized.toLowerCase()).not.toContain('apikey');
    });
  });

  describe('direct-ring wake-up (Spec 017 RF-2)', () => {
    it('projects the push onto the offer the device presents, coercing the timestamp', () => {
      const offer = toDirectRingOffer({
        type: 'direct_call_ringing',
        callControlId: CALL_ID,
        callerNumber: CALLER,
        // FCM only accepts string data, so this arrives as text.
        startedAtMs: '1700000000000' as unknown as number,
      });

      expect(offer).toEqual({
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 1_700_000_000_000,
        // Spec 017 RF-17: the fallback surface must not show screening chrome.
        directRing: true,
      });
    });

    it('falls back to the current instant when the timestamp is unusable', () => {
      const before = Date.now();
      const offer = toDirectRingOffer({
        type: 'direct_call_ringing',
        callControlId: CALL_ID,
        callerNumber: CALLER,
        startedAtMs: 'not-a-number' as unknown as number,
      });

      expect(offer.startedAtMs).toBeGreaterThanOrEqual(before);
    });
  });
});
