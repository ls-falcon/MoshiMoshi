/**
 * Spec 017 RF-2: waking the app so a trusted caller can ring it directly.
 *
 * A SIP leg can only be delivered to an endpoint that is registered right now, and
 * the app is not registered while it sits idle. The cloud therefore announces the
 * call before dialling: this push wakes the app, the app registers, and the dial
 * lands a moment later.
 *
 * The payload carries the caller's number and leg because the invite cannot: its
 * remote number is the user's own virtual number, not the caller's.
 */

export const DIRECT_RING_PUSH_TYPE = 'direct_call_ringing';

export interface DirectRingPushPayload {
  type: typeof DIRECT_RING_PUSH_TYPE;
  /** The caller's leg, which the device reports back on accept or decline. */
  callControlId: string;
  /** Strict E.164, already normalised by the backend. */
  callerNumber: string;
  startedAtMs: number;
}

/** True when a message is a direct-ring wake-up with enough data to act on. */
export function isDirectRingPushPayload(value: unknown): value is DirectRingPushPayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.type === DIRECT_RING_PUSH_TYPE &&
    typeof record.callControlId === 'string' &&
    record.callControlId.length > 0 &&
    typeof record.callerNumber === 'string' &&
    record.callerNumber.length > 0
  );
}
