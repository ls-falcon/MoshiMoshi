import type { WebRtcCallManager } from './webrtc-call-manager';
import { createCallManager } from './create-call-manager';

/**
 * Spec 014, Spec 017: the process's single live-call manager.
 *
 * ## Why one instance and not one per call
 *
 * A Telnyx client reattaches the session stored on the device when `connect()`
 * runs again on the same credential, and the gateway then releases the call that
 * was attached to the previous socket. Observed on a live device leg:
 *
 *   `bye { callID, cause: 'DESTINATION_OUT_OF_ORDER', sipCode: 502,
 *          sipReason: 'Ringing' }`
 *
 * one second after the user answered — the invitation was destroyed before the
 * answer could land, so no `call.answered` ever reached the backend and the bridge
 * timed out into a mailbox handoff.
 *
 * The app used to build a manager in two places: the FCM handler that pre-warms
 * the registration (`index.ts`), and the navigator that answers. Both must drive
 * the same registration, and so must the foreground push and the background one.
 *
 * ## One caller at a time
 *
 * The registry is not a pool: a second account cannot exist in one process, and a
 * live call always wins over a rotated token, because releasing a registration
 * mid-call would drop the call.
 */

export type CallManagerFactory = (accessToken: string) => WebRtcCallManager;

interface Registration {
  accessToken: string;
  manager: WebRtcCallManager;
}

let current: Registration | null = null;

/**
 * Returns the session's manager, creating it on first use.
 *
 * A rotated access token replaces the manager only while no call is live.
 */
export function liveCallManager(
  accessToken: string,
  factory: CallManagerFactory = createCallManager,
): WebRtcCallManager {
  if (current !== null) {
    if (current.accessToken === accessToken || current.manager.call !== null) {
      return current.manager;
    }
    void current.manager.release().catch(() => undefined);
  }

  const manager = factory(accessToken);
  current = { accessToken, manager };
  return manager;
}

/** The manager already built for this process, or null. */
export function peekLiveCallManager(): WebRtcCallManager | null {
  return current?.manager ?? null;
}

/**
 * Releases the registration and forgets it.
 *
 * Called when a background ring is over without an answer, and when the session
 * ends. Idempotent.
 */
export function releaseLiveCallManager(): void {
  const registration = current;
  current = null;
  void registration?.manager.release().catch(() => undefined);
}

/** Test seam: forgets the registry without touching the manager. */
export function resetLiveCallManagerForTests(): void {
  current = null;
}
