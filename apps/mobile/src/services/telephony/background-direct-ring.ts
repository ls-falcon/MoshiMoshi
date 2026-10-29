import type { ActiveCallTakeoverPayload } from '../../modules/telecom/call-intent';
import type { TelecomCallPort } from '../../modules/telecom/telecom-call-port';

/**
 * Spec 017 RF-2: a direct-ring call ringing a backgrounded or locked phone.
 *
 * The cloud announces the call by push and dials 1.5 seconds later. For the dial to
 * land, the device must be registered on SIP at that moment — and while the app is
 * in the background nothing is registered, because registration is a JS operation.
 *
 * So the headless task does exactly one job: register, and stay alive for the ring
 * so the invite is not dropped when the task ends. The call screen itself is drawn
 * natively by `ScreeningCallReceiver`, which does not need JS; when the user taps
 * Answer the app comes to the foreground and the normal flow takes over. Answering
 * or declining *from the headless task* is the fast path that avoids waiting for
 * that launch.
 *
 * ## Why the lifetime is bounded
 *
 * A background task that never settles is a task Android may kill, and a promise
 * held open forever would leak the registration. The window is the ring window
 * plus a margin: after that the call has either been answered, declined, or handed
 * to the mailbox by the backend, and there is nothing left to wait for.
 */

/** The ring window (Spec 017 RF-8) plus a margin for the settle webhooks. */
export const BACKGROUND_RING_WINDOW_MS = 35_000;

export interface DirectRingBackgroundDeps {
  /** Registers the SIP identity; resolves when the SDK is ready to receive. */
  beginRegistration: (offer: ActiveCallTakeoverPayload) => Promise<void> | void;
  /** Releases the registration when the ring is over. */
  endRegistration: () => Promise<void> | void;
  /** The native call bus, for the accept/decline the user taps. */
  telecom: Pick<TelecomCallPort, 'addListener'>;
  /** Reports an accept so the backend can record the verdict. Best-effort. */
  reportAnswered: (callControlId: string) => Promise<unknown>;
  /** Reports a decline so the caller goes to the mailbox (RF-7). */
  reportDeclined: (callControlId: string) => Promise<unknown>;
  timeoutMs?: number;
}

/**
 * Runs the background half of a direct ring.
 *
 * Resolves when the ring is over — accepted, declined, or the window elapsed — so
 * the headless task ends and Android is free to reclaim the process.
 */
export async function runBackgroundDirectRing(
  offer: ActiveCallTakeoverPayload,
  deps: DirectRingBackgroundDeps,
): Promise<'answered' | 'declined' | 'expired'> {
  const timeoutMs = deps.timeoutMs ?? BACKGROUND_RING_WINDOW_MS;

  try {
    await deps.beginRegistration(offer);
  } catch {
    // Without a registration the dial has nowhere to land; the backend's timeout
    // then hands the caller to the mailbox, which is the same outcome as no answer.
    return 'expired';
  }

  try {
    const outcome = await waitForVerdict(offer.callControlId, deps, timeoutMs);
    if (outcome === 'answered') {
      // The call is live: tearing the registration down here would drop the leg
      // before the foreground app can take it over, which is exactly what the
      // native Answer action is launching.
      return outcome;
    }
    await Promise.resolve(deps.endRegistration()).catch(() => undefined);
    return outcome;
  } catch (error) {
    await Promise.resolve(deps.endRegistration()).catch(() => undefined);
    throw error;
  }
}

function waitForVerdict(
  callControlId: string,
  deps: DirectRingBackgroundDeps,
  timeoutMs: number,
): Promise<'answered' | 'declined' | 'expired'> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: 'answered' | 'declined' | 'expired') => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      unsubscribeAnswered();
      unsubscribeDeclined();
      resolve(outcome);
    };

    const timer = setTimeout(() => finish('expired'), timeoutMs);

    const unsubscribeAnswered = deps.telecom.addListener('answered', (event) => {
      if (event.callControlId !== callControlId) {
        return;
      }
      void Promise.resolve(deps.reportAnswered(callControlId)).catch(() => undefined);
      finish('answered');
    });

    const unsubscribeDeclined = deps.telecom.addListener('declined', (event) => {
      if (event.callControlId !== callControlId) {
        return;
      }
      void Promise.resolve(deps.reportDeclined(callControlId)).catch(() => undefined);
      finish('declined');
    });
  });
}
