import { requireOptionalNativeModule } from 'expo';

import type {
  ActiveCallTakeoverPayload,
  TakeoverScreenLauncher,
} from './call-intent';
import type { CallerIdentity } from '@moshimoshi/shared';

/**
 * Spec 014 Task 2: the one seam between JS policy and the native self-managed
 * system incoming-call module.
 *
 * The module is resolved optionally: it exists only in a development/production
 * build, never in Expo Go or Jest. When it is absent the port degrades to a
 * no-op that reports "not presentable", which is exactly what Task 4 needs to
 * choose the in-app overlay instead (RF-11). Nothing here throws on a platform
 * that has no Telecom.
 *
 * The events the platform fires when the user answers/declines/hangs up on the
 * system screen are exposed as a subscription so the Task 4 coordinator can
 * react without importing the native module directly.
 */

export type TelecomCallEventName = 'answered' | 'declined' | 'disconnected';

export interface TelecomCallEvent {
  /** The `call_control_id` of the call the event belongs to. */
  callControlId: string;
}

export type TelecomCallEventListener = (event: TelecomCallEvent) => void;
export type TelecomCallUnsubscribe = () => void;

/**
 * An offer the native notification handed back when it launched the app. The
 * `autoAnswer` flag is true only for the notification's Answer action; tapping
 * the notification body adopts the offer into the in-app overlay instead.
 *
 * It now carries the same screening context the realtime frame does — name
 * result, caller identity and deadline — because the notification is the only
 * transport when the socket is down.
 */
export interface TelecomLaunchOffer extends ActiveCallTakeoverPayload {
  autoAnswer: boolean;
}

/** What the native intent actually carries: a Bundle of primitives. */
interface NativeLaunchOffer {
  callControlId: string;
  callerNumber: string;
  startedAtMs: number;
  autoAnswer: boolean;
  /** `nameMatch` as a string; anything else is dropped on the way in. */
  nameMatch?: string | null;
  /** The identity as JSON, because a Bundle cannot carry an object. */
  callerIdentity?: string | null;
  deadlineAtMs?: number | null;
  /** True for a whitelisted call: the assistant is not in it. */
  directRing?: boolean | null;
}

/** The shape the port exposes to the rest of the app. */
export interface TelecomCallPort {
  /** True when the platform can present a system incoming-call screen at all. */
  canPresentSystemCall(): Promise<boolean>;
  /** Presents the system incoming-call screen. Resolves false when it could not. */
  presentIncomingCall(payload: ActiveCallTakeoverPayload): Promise<boolean>;
  /** Dismisses a ringing call without a user-facing event (decline/timeout). */
  dismissIncomingCall(callControlId: string): Promise<void>;
  /** Answers the ringing native connection (notification Answer action). */
  answerIncomingCall(callControlId: string): Promise<void>;
  /** Reads and clears the offer carried by the notification's launch intent. */
  consumeLaunchOffer(): Promise<TelecomLaunchOffer | null>;
  /**
   * Reads and clears the voicemail id carried by the notification's launch
   * intent (Spec 019 RF-19). Resolves null when the app was opened some other way.
   */
  consumeLaunchVoicemail(): Promise<number | null>;
  /** Ends the connection after a call is no longer ringing. */
  endCall(): Promise<void>;
  /** Subscribes to a platform call event; returns an unsubscribe function. */
  addListener(
    event: TelecomCallEventName,
    listener: TelecomCallEventListener,
  ): TelecomCallUnsubscribe;
}

/**
 * The native surface. Mirrors `TelecomCallModule.kt` exactly; kept minimal and
 * unexported so nothing outside this file depends on the native shape.
 */
interface NativeTelecomCallModule {
  canPresentSystemCall(): Promise<boolean>;
  presentIncomingCall(
    callControlId: string,
    callerNumber: string,
    startedAtMs: number,
    nameMatch: string | null,
    callerIdentity: string | null,
    deadlineAtMs: number | null,
  ): Promise<boolean>;
  dismissIncomingCall(callControlId: string): Promise<void>;
  answerIncomingCall(callControlId: string): Promise<void>;
  consumeLaunchOffer(): Promise<NativeLaunchOffer | null>;
  consumeLaunchVoicemail(): Promise<number | null>;
  endCall(): Promise<void>;
  addListener(
    event: TelecomCallEventName,
    listener: TelecomCallEventListener,
  ): { remove(): void };
}

const NATIVE_MODULE_NAME = 'TelecomCall';

/** A port for a platform that has no native module (Expo Go, Jest, iOS). */
export function createUnavailableTelecomCallPort(): TelecomCallPort {
  return {
    canPresentSystemCall: async () => false,
    presentIncomingCall: async () => false,
    dismissIncomingCall: async () => undefined,
    answerIncomingCall: async () => undefined,
    consumeLaunchOffer: async () => null,
    consumeLaunchVoicemail: async () => null,
    endCall: async () => undefined,
    addListener: () => () => undefined,
  };
}

/** A port over the real native module. */
export function createNativeTelecomCallPort(
  nativeModule: NativeTelecomCallModule,
): TelecomCallPort {
  return {
    canPresentSystemCall: () => nativeModule.canPresentSystemCall(),
    presentIncomingCall: (payload) =>
      nativeModule.presentIncomingCall(
        payload.callControlId,
        payload.callerNumber,
        payload.startedAtMs,
        payload.nameMatch ?? null,
        payload.callerIdentity ? JSON.stringify(payload.callerIdentity) : null,
        payload.deadlineAtMs ?? null,
      ),
    dismissIncomingCall: (callControlId) =>
      nativeModule.dismissIncomingCall(callControlId),
    answerIncomingCall: (callControlId) =>
      nativeModule.answerIncomingCall(callControlId),
    consumeLaunchOffer: async () => {
      const raw = await nativeModule.consumeLaunchOffer();
      return raw === null ? null : toLaunchOffer(raw);
    },
    consumeLaunchVoicemail: () => nativeModule.consumeLaunchVoicemail(),
    endCall: () => nativeModule.endCall(),
    addListener: (event, listener) => {
      const subscription = nativeModule.addListener(event, listener);
      return () => subscription.remove();
    },
  };
}

const NAME_MATCHES = new Set(['MATCH', 'MISMATCH', 'UNKNOWN']);
const LINE_TYPES = new Set(['MOBILE', 'FIXED', 'VOIP', 'UNKNOWN']);
const RISK_LEVELS = new Set(['LOW', 'MEDIUM', 'HIGH']);

/**
 * Rebuilds the typed offer from the primitives the intent carried.
 *
 * Every field is validated: the intent is a launch surface, and a malformed
 * identity must degrade to "no identity" rather than throw on the way to the
 * screening screen.
 */
export function toLaunchOffer(raw: NativeLaunchOffer): TelecomLaunchOffer {
  const nameMatch =
    typeof raw.nameMatch === 'string' && NAME_MATCHES.has(raw.nameMatch)
      ? (raw.nameMatch as 'MATCH' | 'MISMATCH' | 'UNKNOWN')
      : undefined;
  const callerIdentity = parseCallerIdentity(raw.callerIdentity);
  const deadlineAtMs =
    typeof raw.deadlineAtMs === 'number' && raw.deadlineAtMs > 0
      ? raw.deadlineAtMs
      : undefined;

  return {
    callControlId: raw.callControlId,
    callerNumber: raw.callerNumber,
    startedAtMs: raw.startedAtMs,
    autoAnswer: raw.autoAnswer === true,
    ...(nameMatch !== undefined ? { nameMatch } : {}),
    ...(callerIdentity !== undefined ? { callerIdentity } : {}),
    ...(deadlineAtMs !== undefined ? { deadlineAtMs } : {}),
    // Spec 017 RF-17: carried so the surface opened from the notification is the
    // plain incoming call for a whitelisted number, never the screening one.
    ...(raw.directRing === true ? { directRing: true } : {}),
  };
}

function parseCallerIdentity(raw: string | null | undefined): CallerIdentity | undefined {
  if (typeof raw !== 'string' || raw.length === 0) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<CallerIdentity> | null;
    if (parsed === null || typeof parsed !== 'object') {
      return undefined;
    }
    return {
      carrier: typeof parsed.carrier === 'string' ? parsed.carrier : null,
      lineType:
        typeof parsed.lineType === 'string' && LINE_TYPES.has(parsed.lineType)
          ? (parsed.lineType as CallerIdentity['lineType'])
          : 'UNKNOWN',
      riskScore: typeof parsed.riskScore === 'number' ? parsed.riskScore : 0,
      riskLevel:
        typeof parsed.riskLevel === 'string' && RISK_LEVELS.has(parsed.riskLevel)
          ? (parsed.riskLevel as CallerIdentity['riskLevel'])
          : 'LOW',
    };
  } catch {
    return undefined;
  }
}

/** Picks the native port when the module is present, otherwise the no-op one. */
export function resolveTelecomCallPort(
  nativeModule: NativeTelecomCallModule | null,
): TelecomCallPort {
  return nativeModule
    ? createNativeTelecomCallPort(nativeModule)
    : createUnavailableTelecomCallPort();
}

/**
 * The app-wide port. `requireOptionalNativeModule` returns null where the native
 * module is absent, so this is safe to import from any context.
 */
export const telecomCall: TelecomCallPort = resolveTelecomCallPort(
  requireOptionalNativeModule<NativeTelecomCallModule>(NATIVE_MODULE_NAME),
);

/**
 * Wraps the port into the {@link TakeoverScreenLauncher} the FCM handler already
 * expects (Spec 008 RF-1), so the background push presents the system call
 * screen with no change to `call-intent.ts`.
 *
 * When the system screen cannot be shown the optional `fallback` launcher runs
 * instead (RF-11); the background handler passes the logging launcher, because a
 * headless context cannot render the in-app overlay — the foreground coordinator
 * owns that path (Task 4).
 */
export function createSystemTakeoverLauncher(
  port: TelecomCallPort,
  fallback?: TakeoverScreenLauncher,
): TakeoverScreenLauncher {
  return {
    async launchTakeoverScreen(payload) {
      let presented = false;
      try {
        presented = await port.presentIncomingCall(payload);
      } catch {
        presented = false;
      }

      if (!presented && fallback) {
        await fallback.launchTakeoverScreen(payload);
      }
    },
  };
}
