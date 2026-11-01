import type { CallerIdentity, DeepfakeVerdict, DirectRingPushPayload } from '@moshimoshi/shared';

/**
 * Spec 008 RF-1: waking the app to offer a live call.
 *
 * ## What is real and what is not
 *
 * The **payload contract and the dispatch logic are real and tested**: a
 * background message arriving with a takeover payload is recognised, validated,
 * and handed to a launcher. The launcher is a port, because presenting an Android
 * Full-Screen Incoming Call Intent requires
 * `@react-native-firebase/messaging` plus a native `ConnectionService` activity,
 * and **this repository has neither**. Writing the Kotlin here would produce code
 * that cannot be compiled or verified on this machine, which is worse than an
 * honest seam.
 *
 * What remains native is recorded in
 * `docs/specs/008-active-call-controls/tasks.md`: register the background handler
 * against FCM, and add the activity plus the `USE_FULL_SCREEN_INTENT` permission
 * and channel through an Expo config plugin. Nothing in this file needs to change
 * when that lands — only the default launcher.
 */

/**
 * Projects a validated direct-ring wake-up onto the offer the device presents.
 *
 * Spec 017 RF-2: the push carries the caller's number and leg because the SIP
 * invite cannot — its remote number is the user's own virtual number. FCM only
 * accepts string data, so `startedAtMs` arrives as text and is coerced here.
 */
export function toDirectRingOffer(
  payload: DirectRingPushPayload,
): ActiveCallTakeoverPayload {
  const startedAtMs = Number(payload.startedAtMs);
  return {
    callControlId: payload.callControlId,
    callerNumber: payload.callerNumber,
    startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : Date.now(),
    // Spec 017 RF-17: this is not a screening, so the fallback surface must not
    // show the assistant's name-match or transcript chrome.
    directRing: true,
  };
}

/** The message `type` that means "a screened call is waiting for you". */
export const ACTIVE_CALL_TAKEOVER_TYPE = 'active_call_takeover';

function readCallerIdentity(data: Record<string, unknown>): CallerIdentity | undefined {
  // The realtime frame carries an object; FCM only accepts string values, so the
  // same field arrives there as JSON text.
  const raw = data.callerIdentity;
  let record: unknown = raw;

  if (typeof raw === 'string') {
    try {
      record = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }

  if (typeof record !== 'object' || record === null) {
    return undefined;
  }
  const r = record as Record<string, unknown>;
  const carrier = typeof r.carrier === 'string' ? r.carrier : null;
  const lineType = r.lineType;
  const riskScore = r.riskScore;
  const riskLevel = r.riskLevel;
  if (typeof lineType !== 'string' || typeof riskScore !== 'number' || typeof riskLevel !== 'string') {
    return undefined;
  }
  return {
    carrier,
    lineType: lineType as CallerIdentity['lineType'],
    riskScore,
    riskLevel: riskLevel as CallerIdentity['riskLevel'],
  };
}

/** What the takeover UI needs, and nothing more (RF-4). */
export interface ActiveCallTakeoverPayload {
  callControlId: string;
  /** Strict E.164, already normalised by the backend (RF-6). */
  callerNumber: string;
  startedAtMs: number;
  /** Caller identity/risk (Spec 016), optional. */
  callerIdentity?: CallerIdentity;
  /** Spec 018: advisory name-match result. */
  nameMatch?: 'MATCH' | 'MISMATCH' | 'UNKNOWN';
  /** Spec 018: accumulated live transcript of the reason. */
  transcript?: string;
  /** Spec 009 RF-8: epoch milliseconds at which the offer expires. */
  deadlineAtMs?: number;
  /**
   * Spec 017 RF-17, Spec 020 RF-3: this is not a screening. Set on a direct-ring
   * wake-up and by the coordinator while a `DIRECT_RING` window is in force, so
   * the surface rings like a normal call instead of showing screening chrome.
   */
  directRing?: boolean;
  /** Spec 006: the carrier's synthetic-voice verdict, once it exists. */
  deepfake?: DeepfakeVerdict;
}

/** The minimum shape of a remote message this module inspects. */
export interface RemoteMessageLike {
  data?: Record<string, unknown> | undefined;
}

/**
 * Presents the full-screen incoming-call UI. Implemented natively in Task 3.
 */
export interface TakeoverScreenLauncher {
  launchTakeoverScreen(payload: ActiveCallTakeoverPayload): Promise<void>;
}

/** Reads a string field out of a possibly-absent message data bag. */
function readString(data: Record<string, unknown> | undefined, key: string): string {
  const value = data?.[key];
  return typeof value === 'string' ? value : '';
}

/** Reads a numeric field, tolerating the string form FCM sometimes delivers. */
function readNumber(data: Record<string, unknown> | undefined, key: string): number {
  const value = data?.[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/** Reads a boolean field, tolerating FCM's string form. */
function readBoolean(data: Record<string, unknown> | undefined, key: string): boolean | undefined {
  const value = data?.[key];
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === '1' || value === 1) return true;
  if (value === 'false' || value === '0' || value === 0) return false;
  return undefined;
}

/**
 * True when a remote message is a takeover prompt we can act on.
 *
 * Total by design: an unrecognised or malformed message is simply not a takeover,
 * which is the safe outcome. Nothing here throws, because it runs against data
 * that arrived while the app was not running.
 */
export function isActiveCallTakeoverPayload(
  data: unknown,
): data is ActiveCallTakeoverPayload & Record<string, unknown> {
  if (typeof data !== 'object' || data === null) {
    return false;
  }

  const record = data as Record<string, unknown>;

  return (
    record.type === ACTIVE_CALL_TAKEOVER_TYPE &&
    readString(record, 'callControlId').length > 0 &&
    readString(record, 'callerNumber').length > 0
  );
}

/** Projects a validated payload to the fields the UI consumes. */
export function toTakeoverPayload(data: Record<string, unknown>): ActiveCallTakeoverPayload {
  // The realtime frame calls the deadline `deadlineAtMs`; the FCM payload calls
  // it `deadlineAt`. Both are read so the device can enforce the window locally.
  const deadlineAtMs =
    readNumber(data, 'deadlineAtMs') || readNumber(data, 'deadlineAt') || undefined;

  return {
    callControlId: readString(data, 'callControlId'),
    callerNumber: readString(data, 'callerNumber'),
    startedAtMs: readNumber(data, 'startedAtMs'),
    callerIdentity: readCallerIdentity(data),
    nameMatch: readNameMatch(data),
    ...(deadlineAtMs !== undefined ? { deadlineAtMs } : {}),
    ...(readBoolean(data, 'directRing') ? { directRing: true } : {}),
  };
}

function readNameMatch(data: Record<string, unknown>): 'MATCH' | 'MISMATCH' | 'UNKNOWN' | undefined {
  const value = data.nameMatch;
  return value === 'MATCH' || value === 'MISMATCH' || value === 'UNKNOWN' ? value : undefined;
}

/**
 * Builds the background message handler.
 *
 * Returns without throwing on anything: a crash inside a background handler is
 * invisible to the user and fatal to the feature, and a launch failure must not
 * take down message handling for every other notification type.
 */
export function createTakeoverIntentHandler(launcher: TakeoverScreenLauncher) {
  return async function handleRemoteMessage(message: RemoteMessageLike): Promise<void> {
    const data = message?.data;

    if (!isActiveCallTakeoverPayload(data)) {
      return;
    }

    try {
      await launcher.launchTakeoverScreen(toTakeoverPayload(data));
    } catch {
      // The intent could not be presented; the call itself is unaffected and the
      // user can still find it in the history.
    }
  };
}