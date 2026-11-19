import type { ActiveCallTakeoverPayload } from '../../modules/telecom/call-intent';
import type { TelecomCallPort } from '../../modules/telecom/telecom-call-port';
import { ANSWER_OFFER_DEADLINE_MS } from '@moshimoshi/shared';
import type { ExceptionMode } from '@moshimoshi/shared';

/**
 * Spec 014 Task 4: the single place the two offer transports converge.
 *
 * A screened call reaches the device either as a realtime frame (foreground) or
 * as an FCM push (locked/background). Both carry the same
 * {@link ActiveCallTakeoverPayload}, and both must produce exactly **one** surface
 * for the call (RF-12): the system incoming-call screen when the platform can show
 * it, otherwise the in-app overlay (RF-11).
 *
 * The coordinator owns only the presentation and offer lifecycle. The live media
 * path is the manager's job (the screen connects), and the caller-side settlement
 * on timeout/hangup is the backend's (Spec 009). The local deadline timer is a
 * dismissal fallback, not an authority: it only hides a surface whose offer the
 * backend has already expired, and a missed frame can never keep an offer alive.
 *
 * Signed-out is a hard no-op (RF-14): with no session there is nothing to answer,
 * and presenting would only offer a call the device cannot settle.
 */

/** The slice of the signed-in session the coordinator needs. */
export interface TakeoverSessionRef {
  accessToken: string;
}

export interface TakeoverCoordinatorDeps {
  telecom: TelecomCallPort;
  /** The current session, or null when signed out (RF-14). */
  getSession: () => TakeoverSessionRef | null;
  /** Declines the offered call server-side (RF-7). Best-effort. */
  declineCall: (accessToken: string, callControlId: string) => Promise<unknown>;
  /** Sends the offered call to the mailbox (Spec 019 RF-3). Best-effort. */
  sendToVoicemail: (accessToken: string, callControlId: string) => Promise<unknown>;
  /**
   * Spec 020 RF-3, RF-9: the exception mode in force on the device right now.
   * Optional so a caller without a local window (or a test) needs no plumbing;
   * absent means "no exception".
   */
  resolveExceptionMode?: () => Promise<ExceptionMode | null>;
  /** Present the in-app overlay because the system screen is unavailable (RF-11). */
  showOverlay: (offer: ActiveCallTakeoverPayload) => void;
  /** Hide every offer surface. */
  hideSurface: () => void;
  /** Hand an answered offer to the conversation screen (RF-4). */
  startConversation: (offer: ActiveCallTakeoverPayload) => void;
}

export class TakeoverCoordinator {
  private current: ActiveCallTakeoverPayload | null = null;

  /** Set once a call has been answered or settled, so a late duplicate is ignored. */
  private handledCallId: string | null = null;

  /** Spec 009 RF-8: hides a surface whose offer the backend already expired. */
  private deadlineTimer: ReturnType<typeof setTimeout> | null = null;

  private subscriptions: (() => void)[] = [];

  constructor(private readonly deps: TakeoverCoordinatorDeps) {}

  /** Subscribes to the system call screen's callbacks. Returns an unsubscribe. */
  attach(): () => void {
    this.detach();
    this.subscriptions = [
      this.deps.telecom.addListener('answered', (event) => {
        void this.handleSystemAnswered(event.callControlId);
      }),
      this.deps.telecom.addListener('declined', (event) => {
        void this.handleSystemDeclined(event.callControlId);
      }),
      this.deps.telecom.addListener('disconnected', (event) => {
        this.handleSystemDisconnected(event.callControlId);
      }),
    ];

    return () => this.detach();
  }

  detach(): void {
    for (const unsubscribe of this.subscriptions) {
      unsubscribe();
    }
    this.subscriptions = [];
    // A pending deadline must not outlive the coordinator that armed it.
    this.clearDeadline();
  }

  get currentOffer(): ActiveCallTakeoverPayload | null {
    return this.current;
  }

  /**
   * An offer arrived from either transport (RF-1, RF-2, RF-11, RF-12, RF-14).
   *
   * Exactly one surface is produced per call: a second offer while one is being
   * presented is ignored, and a duplicate of an already-answered or settled call
   * is ignored. When the system screen is not presentable the overlay is shown
   * instead.
   */
  async presentOffer(offer: ActiveCallTakeoverPayload): Promise<void> {
    if (this.deps.getSession() === null) {
      return;
    }
    if (this.current !== null || offer.callControlId === this.handledCallId) {
      return;
    }

    const presentedOffer = await this.withExceptionMode(offer);
    this.current = presentedOffer;
    this.armDeadline(presentedOffer);

    let presented = false;
    try {
      presented = await this.deps.telecom.presentIncomingCall(presentedOffer);
    } catch {
      presented = false;
    }

    if (!presented) {
      this.deps.showOverlay(presentedOffer);
    }
  }

  /**
   * Adopts an offer that the native notification already presented. Unlike
   * {@link presentOffer}, this never asks Telecom to create another call: the
   * notification (and the native connection behind it) is the surface, and the
   * app only needs to render the overlay on top of it once it is foreground.
   *
   * Idempotent for the same call and ignored for a call already handled or for
   * a second call while another offer is live (RF-12/RF-13).
   */
  adoptOffer(offer: ActiveCallTakeoverPayload): void {
    if (this.deps.getSession() === null) {
      return;
    }
    if (offer.callControlId === this.handledCallId) {
      return;
    }
    if (this.current !== null && this.current.callControlId !== offer.callControlId) {
      return;
    }

    this.current = offer;
    this.armDeadline(offer);
    this.deps.showOverlay(offer);
  }

  /**
   * Spec 009 RF-8: the assistant restarted the decision window when the reason
   * prompt ended and when the caller started giving it. Re-arm the local dismissal
   * timer so the surface does not vanish while the backend still accepts an answer.
   */
  extendOffer(callControlId: string, deadlineAtMs: number): void {
    if (this.current?.callControlId !== callControlId) {
      return;
    }
    this.current = { ...this.current, deadlineAtMs };
    this.armDeadline(this.current);
  }

  /**
   * Spec 020 RF-3, RF-9: a window that is still in force on the device changes
   * what the offer surface shows, even when the cloud mirror is behind.
   *
   * `DIRECT_RING` means "do not screen": the offer still rings the device — that
   * is the only way it can ring without the cloud dialling a leg — but it carries
   * no name match and no transcript, so the user gets a plain incoming call
   * instead of an assistant summary they did not ask for. `BASIC_SCREENING` keeps
   * the screening surface: the assistant runs, and it never blocks.
   *
   * A lookup failure is not an error: no window means today's behaviour.
   */
  private async withExceptionMode(
    offer: ActiveCallTakeoverPayload,
  ): Promise<ActiveCallTakeoverPayload> {
    if (this.deps.resolveExceptionMode === undefined) {
      return offer;
    }

    try {
      const mode = await this.deps.resolveExceptionMode();
      if (mode !== 'DIRECT_RING') {
        return offer;
      }
      return { ...offer, directRing: true };
    } catch {
      return offer;
    }
  }

  /** The user answered from the in-app overlay (RF-4). Idempotent (RF-13). */
  async answer(): Promise<void> {
    const offer = this.current;
    if (offer === null || this.deps.getSession() === null) {
      return;
    }

    this.handOff(offer);
  }

  /** The user declined the offer (RF-7). */
  async decline(): Promise<void> {
    const offer = this.current;
    if (offer === null) {
      return;
    }

    const session = this.deps.getSession();
    this.finish(offer);
    await this.deps.telecom.dismissIncomingCall(offer.callControlId);

    if (session !== null) {
      // Fire-and-forget: the backend enforces the deadline, so a failed decline
      // still resolves the offer as missed.
      void this.deps.declineCall(session.accessToken, offer.callControlId).catch(() => undefined);
    }
  }

  /**
   * The user sent the screened call to the mailbox (Spec 019 RF-3).
   *
   * Not a decline: the caller stays connected and the backend plays the greeting
   * and records. The offer surface is cleared either way, so the call cannot be
   * answered from a stale screen afterwards.
   */
  async voicemail(): Promise<void> {
    const offer = this.current;
    if (offer === null) {
      return;
    }

    const session = this.deps.getSession();
    this.finish(offer);
    await this.deps.telecom.dismissIncomingCall(offer.callControlId);

    if (session !== null) {
      // Fire-and-forget, same as decline: a failed request leaves the call on the
      // backend deadline, which now ends in the mailbox too.
      void this.deps
        .sendToVoicemail(session.accessToken, offer.callControlId)
        .catch(() => undefined);
    }
  }

  /**
   * The offer is over without an answer (caller hung up or the deadline passed).
   * The backend already settled it, so there is no decline to send (RF-8, RF-9).
   */
  settle(): void {
    const offer = this.current;
    if (offer === null) {
      return;
    }

    this.finish(offer);
    void this.deps.telecom.dismissIncomingCall(offer.callControlId);
  }

  /**
   * Spec 014 RF-9: the backend says this offer no longer exists (caller hung up
   * or the window expired). Dismiss the surface without sending a request.
   */
  withdraw(callControlId: string): void {
    if (this.current?.callControlId === callControlId) {
      this.settle();
    }
  }

  private handleSystemAnswered(callControlId: string): void {
    const offer = this.current;
    if (
      offer === null ||
      offer.callControlId !== callControlId ||
      this.deps.getSession() === null
    ) {
      return;
    }

    this.handOff(offer);
  }

  private async handleSystemDeclined(callControlId: string): Promise<void> {
    if (this.current?.callControlId !== callControlId) {
      return;
    }
    await this.decline();
  }

  private handleSystemDisconnected(callControlId: string): void {
    if (this.current?.callControlId !== callControlId) {
      return;
    }
    this.settle();
  }

  /** Marks the offer answered and hands it to the conversation screen. */
  private handOff(offer: ActiveCallTakeoverPayload): void {
    this.finish(offer);
    // Spec 009 RF-22: the connecting screen replaces the offer in the same
    // render. Awaiting the native dismissal first left a frame with neither
    // surface, so the app shell flashed between Answer and the call.
    this.deps.startConversation(offer);
    void this.deps.telecom
      .dismissIncomingCall(offer.callControlId)
      .catch(() => undefined);
  }

  /** Records the call as handled and clears the live surface. */
  private finish(offer: ActiveCallTakeoverPayload): void {
    this.handledCallId = offer.callControlId;
    this.current = null;
    this.clearDeadline();
    this.deps.hideSurface();
  }

  /** Spec 009 RF-8: dismiss at the offer's deadline even if no frame arrives. */
  private armDeadline(offer: ActiveCallTakeoverPayload): void {
    this.clearDeadline();
    const deadline = offer.deadlineAtMs ?? offer.startedAtMs + ANSWER_OFFER_DEADLINE_MS;
    const delay = Math.max(0, deadline - Date.now());
    this.deadlineTimer = setTimeout(() => {
      this.deadlineTimer = null;
      this.settle();
    }, delay);
    // Jest/Node keeps the process alive for a pending timer; React Native's
    // numeric handle simply has no `unref`, hence the optional call.
    (this.deadlineTimer as unknown as { unref?: () => void }).unref?.();
  }

  private clearDeadline(): void {
    if (this.deadlineTimer !== null) {
      clearTimeout(this.deadlineTimer);
      this.deadlineTimer = null;
    }
  }
}
