/**
 * Ports for the Spec 006 acoustic stage.
 *
 * The screening hand-off is Spec 008's territory. RF-6 and RF-7 both require the
 * robocall stage to "advance the session to virtual assistant screening", which is
 * a decision this stage makes but cannot carry out, so the destination is an
 * interface with a logging default. Binding the real implementation later is a
 * provider change, not a code change here.
 */

/** Terminal status for a call terminated by acoustic classification (RF-4). */
export const ROBOCALL_BLOCKED_STATUS = 'ROBOCALL_BLOCKED';

/** Terminal status for a call the far end dropped during analysis (RF-9). */
export const CALLER_ABANDONED_STATUS = 'CALLER_ABANDONED';

/** Exact confidence at or above which audio is pre-recorded (RF-3, RF-10). */
export const ROBOCALL_CONFIDENCE_THRESHOLD = 0.8;

/** Maximum speech analysed before the caller is treated as human (RF-6, RF-11). */
export const MAX_ANALYSIS_SPEECH_MS = 3000;

/** Audio handed on when the caller is classified as human. */
export interface ScreeningHandoff {
  callControlId: string;
  userId: number;
  /**
   * Why the acoustic stage cleared the call, for the transcript record.
   *
   * There is deliberately no "the classifier said human" reason: the classifier
   * only ever blocks, so a HUMAN verdict does not conclude a session on its own.
   * A call is only ever cleared by the analysis window expiring (RF-6) or by the
   * audio being unanalysable (RF-7).
   */
  reason: 'analysis_window_elapsed' | 'unanalysable_audio';
  /** Spec 018: the assistant's advisory name comparison, when it ran. */
  nameMatch?: 'MATCH' | 'MISMATCH' | 'UNKNOWN';
  /** Speech captured during analysis, released once the hand-off is queued. */
  audioFrames: Buffer[];
}

/** Receives calls that cleared robocall classification (Spec 008). */
export interface ScreeningHandoffPort {
  beginScreening(handoff: ScreeningHandoff): Promise<void>;
}
