/**
 * Ports the silence gate depends on.
 *
 * Both are deliberately narrow interfaces with a default implementation, because
 * neither collaborator exists yet and the gate must not invent their behaviour:
 *
 *  - **Robocall handoff** is Spec 006. Task 5 requires the gate to forward the
 *    captured speech buffer onwards, not to classify it. Binding an interface
 *    here means Spec 006 supplies an implementation without this spec changing,
 *    and without a circular dependency (arch-avoid-circular-deps).
 *  - **Call alert** is the outbound user-facing channel (push/ring, Spec 008).
 *    RF-5 is a *suppression* requirement, so the gate's contract is expressed
 *    negatively: it must never call this for a silent or abandoned call. A test
 *    asserts zero invocations, which is checkable today even though the transport
 *    behind the port is not built yet.
 *
 * Injecting them by constructor keeps the gate deterministic and free of a
 * service locator.
 */

/** Terminal status for a call the gate terminated for silence (RF-4). */
export const PHANTOM_SILENCE_STATUS = 'PHANTOM_SILENCE';

/** Terminal status for a call the far end dropped before speaking (RF-8). */
export const CALLER_ABANDONED_STATUS = 'CALLER_ABANDONED';

/**
 * Exact silence budget in milliseconds (RF-3, RF-10).
 *
 * Temporarily raised from 2500 ms to 10 s for manual testing on a physical
 * phone: at 2.5 s the gate terminated a real call before the human on the other
 * end had finished saying "hello", so the offer never surfaced and no
 * notification was produced. The spec value is restored before release — this is
 * not a settled requirement, and the 2.5 s budget is what RF-10 tests.
 */
export const SILENCE_THRESHOLD_MS = 10_000;

export interface IncomingCallAlert {
  callControlId: string;
  userId: number;
}

/**
 * Alerts the user that a call is being screened. The gate calls this **only**
 * once speech is confirmed; a phantom or abandoned call must never reach it.
 */
export interface CallAlertPort {
  notifyIncomingCall(params: IncomingCallAlert): Promise<void>;
}

/** The captured audio handed to robocall classification (RF-6). */
export interface SpeechHandoff {
  callControlId: string;
  userId: number;
  /**
   * Identity of the `Call` row, when the sender already resolved it.
   *
   * The silence gate has it, and passing it lets the receiver arm synchronously.
   * Without it the receiver must look the row up, and the first media frames
   * after the hand-off would arrive before its session exists and be dropped.
   */
  callId?: number;
  audioFrames: Buffer[];
}

/** Receives confirmed speech for robocall classification (Spec 006). */
export interface RobocallHandoffPort {
  analyzeSpeech(handoff: SpeechHandoff): Promise<void>;
}
