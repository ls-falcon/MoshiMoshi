import { EventEmitter } from 'node:events';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import {
  ANSWER_OFFER_DEADLINE_MS,
  type AnswerOffer,
  type AnswerOfferState,
} from '@moshimoshi/shared';

/**
 * Spec 009 RF-24 (2026-11-04): how long screening and assistant interaction may
 * hold a caller in total.
 *
 * Activity restarts the 20 s window, so without a ceiling a user could keep a
 * caller on hold indefinitely by sending phrases and letting them answer. The cap
 * is measured from the offer's creation and applies only while the offer is still
 * `offered`: answering settles it, and a conversation then has no deadline at all.
 */
export const SCREENING_INTERACTION_CAP_MS = 180_000;

/**
 * Spec 009 RF-8, RF-10, RF-11, RF-13, RF-15, RF-24: the in-memory home of every
 * live answer offer.
 *
 * ## Why this owns the deadline
 *
 * The 20-second window is a property of the offer, not of any one caller. Keeping
 * the timer beside the state it expires means the deadline is cleared by the same
 * call that settles the offer, so "answered" can never race a late expiry and be
 * overwritten. There is no other place a timeout could be leaked.
 *
 * ## Why the offer survives settlement
 *
 * A settled offer is never removed until shutdown. A redelivered webhook or a
 * second tap must be recognised as a duplicate (RF-15), which is impossible if
 * the record is gone. The cost is one small object per call for the life of the
 * process, which is bounded by call volume and reclaimed on shutdown.
 *
 * ## Events
 *
 * On expiry the registry emits {@link ANSWER_OFFER_EXPIRED_EVENT} with the offer.
 * {@link AnswerOfferService} subscribes and performs the exit actions (hang up,
 * stop the tone, record the miss); the registry itself holds no carrier client
 * and cannot hang up anything, which is what keeps it a pure state machine.
 */

export const ANSWER_OFFER_EXPIRED_EVENT = 'answer-offer:expired';

/** The result of trying to move an offer to a new state. */
export type AnswerOfferSettleOutcome = 'settled' | 'already_final' | 'not_found';

/**
 * The states each state may move to. A final state lists none, so any further
 * move is refused as `already_final` — the invariant RF-15 rests on.
 */
const ALLOWED_TRANSITIONS: Readonly<Record<AnswerOfferState, readonly AnswerOfferState[]>> = {
  offered: ['answering', 'declined', 'expired', 'withdrawn'],
  answering: ['answered', 'withdrawn'],
  answered: [],
  declined: [],
  expired: [],
  withdrawn: [],
};

/** What the service supplies when an offer is created. */
export interface CreateAnswerOfferInput {
  callControlId: string;
  userId: number;
  originNumber: string;
  /** Caller identity (Spec 016), optional. */
  callerIdentity?: import('@moshimoshi/shared').CallerIdentity;
  /** Spec 018: advisory name-match result. */
  nameMatch?: 'MATCH' | 'MISMATCH' | 'UNKNOWN';
  /** Defaults to now. */
  offeredAt?: Date;
  /** Defaults to `offeredAt + ANSWER_OFFER_DEADLINE_MS`. */
  deadlineAt?: Date;
}

interface OfferEntry {
  offer: AnswerOffer;
  deadlineAtMs: number;
  timer: ReturnType<typeof setTimeout> | null;
}

@Injectable()
export class AnswerOfferRegistry extends EventEmitter implements OnModuleDestroy {
  private readonly entries = new Map<string, OfferEntry>();

  constructor() {
    super();
    // Several concurrent calls are normal (RF-13), and each adds a listener.
    this.setMaxListeners(0);
  }

  /** Number of offers ever created and not yet cleared at shutdown. */
  get activeCount(): number {
    return this.entries.size;
  }

  has(callControlId: string): boolean {
    return this.entries.has(callControlId);
  }

  get(callControlId: string): AnswerOffer | null {
    return this.entries.get(callControlId)?.offer ?? null;
  }

  /**
   * The newest offer still waiting for the user, or null.
   *
   * Spec 009 RF-8: the device may reconnect after the offer was broadcast (a dead
   * socket, a cold start from the notification), so the backend has to be able to
   * tell it what is currently on screen. Settled offers are skipped: only
   * `offered` is still actionable.
   */
  openOfferFor(userId: number): AnswerOffer | null {
    let newest: AnswerOffer | null = null;
    for (const entry of this.entries.values()) {
      const offer = entry.offer;
      if (offer.userId !== userId || offer.state !== 'offered') {
        continue;
      }
      if (newest === null || Date.parse(offer.offeredAt) > Date.parse(newest.offeredAt)) {
        newest = offer;
      }
    }
    return newest;
  }

  /**
   * RF-10, RF-13: create an offer and arm its deadline.
   *
   * Idempotent per call: a redelivered human verdict must not restart the window
   * or create a second offer.
   */
  create(input: CreateAnswerOfferInput): AnswerOffer {
    const existing = this.entries.get(input.callControlId);
    if (existing) {
      return existing.offer;
    }

    const offeredAt = input.offeredAt ?? new Date();
    const deadlineAt =
      input.deadlineAt ?? new Date(offeredAt.getTime() + ANSWER_OFFER_DEADLINE_MS);

    const offer: AnswerOffer = {
      callControlId: input.callControlId,
      userId: input.userId,
      originNumber: input.originNumber,
      offeredAt: offeredAt.toISOString(),
      deadlineAt: deadlineAt.toISOString(),
      state: 'offered',
      callerIdentity: input.callerIdentity,
      nameMatch: input.nameMatch,
    };

    const delayMs = Math.max(0, deadlineAt.getTime() - offeredAt.getTime());
    const entry: OfferEntry = {
      offer,
      deadlineAtMs: deadlineAt.getTime(),
      timer: setTimeout(() => this.expire(input.callControlId), delayMs),
    };
    entry.timer?.unref?.();
    this.entries.set(input.callControlId, entry);

    return offer;
  }

  /**
   * RF-11, RF-15: move an offer to `next`, refusing anything its current state
   * does not permit. Clears the deadline so a decision can never be overwritten
   * by the timer it raced.
   */
  settle(callControlId: string, next: AnswerOfferState): AnswerOfferSettleOutcome {
    const entry = this.entries.get(callControlId);
    if (!entry) {
      return 'not_found';
    }
    if (!ALLOWED_TRANSITIONS[entry.offer.state].includes(next)) {
      return 'already_final';
    }

    this.clearTimer(entry);
    entry.offer = { ...entry.offer, state: next };
    return 'settled';
  }

  /**
   * Spec 009 RF-8, RF-24: restart the decision window without changing the offer
   * state.
   *
   * The assistant spends the first seconds of the original window asking for the
   * reason, so extending when that prompt ends (and again when the caller starts
   * answering) gives the user a real amount of time to decide. Once the user has
   * spoken through the assistant, the exchange itself restarts the window — the
   * phrase, its end, and every accepted caller fragment — so the clock the user
   * acts against starts when the caller stops talking.
   *
   * Every restart is clamped to {@link SCREENING_INTERACTION_CAP_MS} from the
   * offer's creation: at the cap the new deadline is already in the past, which
   * makes the timer fire immediately and hands the caller to the mailbox.
   *
   * Only an offer still in `offered` can be extended: once the user is answering,
   * declining or the deadline fired, the new timer would be meaningless.
   */
  extend(callControlId: string, from: Date = new Date()): AnswerOffer | null {
    const entry = this.entries.get(callControlId);
    if (!entry || entry.offer.state !== 'offered') {
      return null;
    }

    this.clearTimer(entry);
    const capAtMs =
      new Date(entry.offer.offeredAt).getTime() + SCREENING_INTERACTION_CAP_MS;
    const deadlineAt = new Date(
      Math.min(from.getTime() + ANSWER_OFFER_DEADLINE_MS, capAtMs),
    );
    entry.offer = { ...entry.offer, deadlineAt: deadlineAt.toISOString() };
    entry.deadlineAtMs = deadlineAt.getTime();
    entry.timer = setTimeout(
      () => this.expire(callControlId),
      Math.max(0, deadlineAt.getTime() - from.getTime()),
    );
    entry.timer?.unref?.();
    return entry.offer;
  }

  /** Forgets a single offer and cancels its deadline. */
  remove(callControlId: string): void {    const entry = this.entries.get(callControlId);
    if (!entry) {
      return;
    }
    this.clearTimer(entry);
    this.entries.delete(callControlId);
  }

  /** RF-8, RF-24: the deadline elapsed with no decision. */
  private expire(callControlId: string): void {
    const entry = this.entries.get(callControlId);
    if (!entry) {
      return;
    }
    entry.timer = null;
    if (ALLOWED_TRANSITIONS[entry.offer.state].length === 0) {
      // Already final; the timer that raced the decision loses.
      return;
    }

    entry.offer = { ...entry.offer, state: 'expired' };
    this.emit(ANSWER_OFFER_EXPIRED_EVENT, entry.offer);
  }

  private clearTimer(entry: OfferEntry): void {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  }

  /** RF-8: nothing outlives the process. */
  disposeAll(): void {
    for (const entry of this.entries.values()) {
      this.clearTimer(entry);
    }
    this.entries.clear();
  }

  onModuleDestroy(): void {
    this.disposeAll();
  }
}
