import type { CallerIdentity } from '../identity/caller-identity';
import type { ScreeningTranscriptFragment } from '../screening/assistant-screening';

/**
 * Spec 009 RF-10, RF-11, RF-15, RF-25: the answer-offer contract shared by the
 * API and the mobile client.
 *
 * A single discriminated `state` is the whole lifecycle. The backend registry
 * and the device both read this one type, so "answered" cannot mean one thing on
 * the server and another on the phone.
 *
 * Timestamps are ISO strings, like every other value that crosses the wire
 * (see `CallHistoryItem`). The registry keeps a millisecond copy internally for
 * its timer, but the contract the client sees stays JSON-friendly.
 */

/** Every state a single offer may occupy, in the order it can be reached. */
export type AnswerOfferState =
  | 'offered'
  | 'answering'
  | 'answered'
  | 'declined'
  | 'expired'
  | 'withdrawn';

/**
 * The actions a user may take on an offer (RF-10; Spec 019 RF-1, RF-2 adds the
 * mailbox handoff as a third one).
 */
export type AnswerAction = 'answer' | 'decline' | 'voicemail';

/**
 * Spanish labels for the actions (RF-25).
 *
 * The UI reads these instead of writing its own strings, so a translated label
 * is changed in exactly one place for both platforms.
 */
export const ANSWER_ACTION_LABELS: Readonly<Record<AnswerAction, string>> = Object.freeze({
  answer: 'Contestar',
  decline: 'Rechazar',
  voicemail: 'Enviar a buzón',
});

/**
 * The single decision window both platforms honour (RF-8, RF-24).
 *
 * Exported rather than inlined so a test and the mobile copy cannot drift from
 * the backend's timer.
 */
export const ANSWER_OFFER_DEADLINE_MS = 20_000;

/** One offered call within its 20-second decision window. */
export interface AnswerOffer {
  callControlId: string;
  userId: number;
  /** Strict E.164, or `ANONYMOUS` when the caller id was concealed. */
  originNumber: string;
  /** ISO instant the offer was created (which is when the push is dispatched). */
  offeredAt: string;
  /** ISO instant the offer expires; `offeredAt + ANSWER_OFFER_DEADLINE_MS`. */  deadlineAt: string;
  state: AnswerOfferState;
  /** Caller identity/risk shown on the screening surface (Spec 016). */
  callerIdentity?: CallerIdentity;
  /** Spec 018: advisory result of the assistant's name comparison. */
  nameMatch?: 'MATCH' | 'MISMATCH' | 'UNKNOWN';
}

/**
 * The screening in force for a user, replayed to a client that connects late.
 *
 * The realtime frames are live broadcasts: a socket that was down when the offer
 * was provisioned misses it entirely, and the screen that comes back from the
 * notification is then a bare offer. This snapshot is the catch-up path — it
 * carries the same fields as the two frames, merged.
 */
export interface ActiveScreeningSnapshot {
  callControlId: string;
  /** Strict E.164. */
  callerNumber: string;
  startedAtMs: number;
  /** Epoch milliseconds at which the offer expires. */
  deadlineAtMs: number;
  nameMatch?: 'MATCH' | 'MISMATCH' | 'UNKNOWN';
  callerIdentity?: CallerIdentity;
  /** The reason, as one string, for the transcript panel. */
  transcript: string;
  fragments: ScreeningTranscriptFragment[];
}
