# Spec 009 — User Answered Call Takeover

## Context and Objective

The system auto-screens every inbound call on the user's Telnyx virtual number: Spec 005 decides
whether the caller spoke, and Spec 006 scores the speech for pre-recorded audio. When both gates
clear, Spec 006 RF-6 classifies the caller as human and advances the session toward virtual
assistant screening — but no assistant exists yet, and nothing tells the user a human is calling.
The call therefore sits connected with no audio and no user awareness.

This spec closes that gap: once the caller is classified as human, the user is notified through a
high-priority push that offers **Answer** and **Decline** actions, and Answer connects the caller
to the user directly. The caller experiences a brief hold tone instead of dead air, and is hung up
if nobody responds.

The objective is a human-in-the-loop answer path that reuses the screening verdicts already being
computed, without introducing a conversational assistant — that is explicitly deferred to a later
spec.

## Users / Actors

- **Registered user with an active virtual number**: the recipient of inbound calls, who decides
  whether to take a screened call.
- **External caller**: the party placing the call, who hears a hold tone while awaiting a decision.

## User Stories

- US-1: As a user, I want my phone to notify me when a screened call reaches me so that I do not
  miss calls from real people.
- US-2: As a user, I want to answer or decline directly from the notification so that I can decide
  without opening the app.
- US-3: As an external caller, I want to hear something while the call is being offered to the user
  so that I do not assume the line is dead and hang up.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN an inbound call is answered for pre-screening, THE SYSTEM shall begin playing a brief hold tone to the caller.
- RF-2: WHEN the auto-screen classifies the caller as human, THE SYSTEM shall deliver one high-priority push notification to the owner of the destination virtual number.
- RF-3: WHEN the auto-screen classifies the caller as a robocall or a silent dial, THE SYSTEM shall suppress all audible, vibration, and push notifications to the user.
- RF-4: THE SYSTEM shall notify the user only after auto-screening has completed, and never before.
- RF-5: WHEN the user activates Answer, THE SYSTEM shall connect the caller to the user and stop the automated handling of that call.
- RF-6: WHEN the user activates Decline, THE SYSTEM shall terminate the call immediately.
- RF-7: WHEN the user activates Answer, THE SYSTEM shall stop the hold tone before connecting the caller to the user.
- RF-8: IF the user does not answer or decline within 20 seconds of the notification, THEN THE SYSTEM shall record the call as a missed call and hand the caller to the mailbox.
- RF-9: IF the notification cannot be delivered to the user, THEN THE SYSTEM shall terminate the call and record it as a missed call.
- RF-10: THE SYSTEM shall present exactly one Answer action and one Decline action per offered call.
- RF-11: IF the user activates Answer more than once for the same call, THEN THE SYSTEM shall perform the answer only once.
- RF-12: IF the caller terminates the call before the user decides, THEN THE SYSTEM shall stop the hold tone, cancel the notification, and record the call without waiting for the 20-second timeout.
- RF-13: IF concurrent inbound calls arrive for the same user, THEN THE SYSTEM shall offer each call separately and conclude each with its own outcome.
- RF-14: THE SYSTEM shall preserve the transcript and screening verdicts recorded before the user answered.
- RF-15: IF a redelivered webhook or a repeated user action arrives for the same call, THEN THE SYSTEM shall treat it as an idempotent duplicate and shall not change an outcome that is already final.
- RF-16: IF the user is unreachable because no notification token exists, notification permission was denied, or the device is offline, THEN THE SYSTEM shall terminate the call without holding it open.
- RF-17: THE SYSTEM shall never expose a call, its origin number, or its transcript to any user other than the owner of the destination virtual number.
- RF-18: THE SYSTEM shall retain no call audio beyond the duration of the call.
- RF-19: THE SYSTEM shall play the hold tone and the no-answer goodbye audio from locally held audio assets, so that offering or concluding a call never depends on network availability or on a per-call synthesis charge.
- RF-20: THE SYSTEM shall sustain an answered call while the device screen is locked, by holding the user connected through a foreground service with a persistent notification.

> **Deferred by Spec 014.** This iteration ships Answer and two-way audio but does
> **not** guarantee the call survives the screen locking; the `ForegroundCallPort`
> is a no-op until the Android foreground service lands. Spec 014 lists this as the
> one Open Question it raises and carries the regression in `docs/todo.md`. See
> `docs/specs/014-incoming-call-answer/spec.md`.
- RF-21: IF the user's connection to the call cannot be established after Answer is activated, THEN THE SYSTEM shall play a brief spoken apology to the caller and terminate the call.
- RF-22: WHEN the user activates Answer, THE SYSTEM shall not present the automatic answer screen to the user as an active call until the user's connection is established.

## Non-Functional Requirements

- RF-23: THE SYSTEM shall deliver the push notification within 2 seconds of the human classification verdict.
- RF-24: THE SYSTEM shall enforce an exact answer timeout of 20 seconds, restarting it when the assistant's
  reason prompt ends, when the first reason fragment arrives, and — once the user has spoken through the
  assistant — when that phrase starts, when it ends, and on every caller fragment accepted into the transcript,
  and shall then hand the caller to the mailbox.
- RF-25: THE SYSTEM shall present all client-facing messages and actions in Spanish (`Contestar`, `Rechazar`, `No se pudo conectar`), while preserving English for internal statuses and telemetry.
- RF-26: THE SYSTEM shall not count the answer offer against the 300 ms pre-answer filter budget.
- RF-27: THE SYSTEM shall authenticate every Answer and Decline action so that one user cannot act on another user's call.
- RF-28: THE SYSTEM shall terminate the hold tone within 500 milliseconds of the user answering or declining.
- RF-29: THE SYSTEM shall cap total screening and assistant interaction at 3 minutes measured from the offer. At
  the cap the caller is handed to the mailbox. A call the user answers is settled and carries no deadline, so the
  cap never applies to a conversation.
- RF-30: WHEN a device connects or returns to the foreground while an offer is still open, THE SYSTEM shall hand
  it the offer and its screening context — name result, caller identity, reason transcript and the exact expiry —
  instead of leaving it with a bare prompt.
- RF-31: WHEN the user activates Answer, THE SYSTEM shall speak a short Spanish wait phrase to the caller while
  the device leg is being established, and shall connect the call even if the phrase cannot be spoken.

## Edge Cases

- **Caller speaks but is classified human at the 3.0-second analysis cap**: the call is offered normally; the cap is not a reason to withhold notification.
- **Codec corruption during scoring**: Spec 006 RF-7 treats the originator as human, so the call is offered rather than dropped.
- **User taps Answer while the notification is being dismissed by the caller hangup**: the outcome is final once written; the later action is a no-op.
- **Notification delivered to a device that then loses network before the user acts**: the 20-second timeout concludes the call; no silent retry is attempted.
- **Device connects after the offer was broadcast** (dead socket, cold start from the notification): the client reads the open offer and its screening context on connect and on foreground, so the screen is complete even though it missed the live frames (RF-30).
- **Caller hangs up while the goodbye audio plays**: the call is already recorded as missed; the termination command is a no-op and the outcome is not rewritten.
- **Goodbye asset is unavailable or rejected by the carrier**: the caller hears silence and the call is terminated immediately rather than held open.
- **Hold tone still playing when the call is terminated**: playback is stopped on every exit path so no audio resource outlives the call.
- **User has never granted notification permission**: the call is not offered at all and is concluded as missed.
- **Device is locked when the user answers**: the foreground service keeps the user's connection alive, so the call is unaffected by the lock.
- **Wait phrase still playing when the bridge completes**: the bridge takes the audio and the phrase is cut; the call is unaffected.
- **Wait phrase cannot be synthesized**: the call connects in silence instead of failing the answer.
- **Answer is activated**: the offer is replaced by the connecting state, never by the application shell.
- **User answers, then the app is force-stopped**: the leg cannot be sustained, so the caller hears the apology and the call concludes rather than hanging indefinitely.
- **Apology audio cannot be played because the connection failed before audio was ever established**: the call is still terminated, without the apology, rather than left open.

## Out of Scope

- **Conversational assistant screening.** No TTS voice assistant, no STT question-and-answer, and no
  transcript-driven screening. That capability is deferred to its own spec, after which the flow
  becomes: screen with the assistant, then transfer to the user on a pass.
- **Transfer or forwarding to the user's personal number.** `destination_personal_number` is stored
  but no transfer action is specified here.
- **Voicemail capture and voicemail summaries.**
- **Any change to the auto-screening verdicts themselves.** This spec consumes the Spec 005 and
  Spec 006 outcomes; it does not retune their thresholds.
- **Notification content beyond the call offer** — no caller-name lookup, no reputation display.
- **iOS.** Android only, per AGENTS.md §10.
- **Rate limiting or abuse controls on the user's answer action**, which is scoped by the existing
  telephony access and lifetime credentials.

## Completion Criteria

- Every RF above is covered by an automated test that fails without the implementation.
- The Answer, Decline, 20-second timeout (restarted after the reason), mailbox handoff, undeliverable-notification, and caller-hangup-during-offer
  paths are each demonstrated end to end.
- Call history shows a distinct Spanish status for a call the user answered and for one they missed.
- A single call can never produce two notifications or two answer actions.
- An answered call survives the device screen being locked, and a failed connection ends the call
  within a bounded time rather than leaving the caller connected to nobody.

## Open Questions

None. All decisions required to implement this spec are recorded in the requirements above.
