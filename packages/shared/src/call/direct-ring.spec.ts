import {
  DIRECT_RING_PUSH_TYPE,
  isDirectRingPushPayload,
} from './direct-ring';

describe('direct ring push contract (Spec 017 RF-2)', () => {
  it('identifies a wake-up payload with the caller leg and number', () => {
    const payload = {
      type: DIRECT_RING_PUSH_TYPE,
      callControlId: 'v3:caller-1',
      callerNumber: '+51987654321',
      startedAtMs: 1_700_000_000_000,
    };

    expect(DIRECT_RING_PUSH_TYPE).toBe('direct_call_ringing');
    expect(isDirectRingPushPayload(payload)).toBe(true);
  });

  it('rejects a payload the app could not act on', () => {
    expect(isDirectRingPushPayload({ type: DIRECT_RING_PUSH_TYPE })).toBe(false);
    expect(
      isDirectRingPushPayload({ type: DIRECT_RING_PUSH_TYPE, callControlId: '', callerNumber: '+1' }),
    ).toBe(false);
    expect(isDirectRingPushPayload({ type: 'other', callControlId: 'a', callerNumber: '+1' })).toBe(
      false,
    );
    expect(isDirectRingPushPayload(null)).toBe(false);
  });
});
