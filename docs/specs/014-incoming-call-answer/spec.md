# Spec 014 — Incoming Screened Call Answer

## Context and Objective

Spec 008 and Spec 009 define the offer lifecycle for a screened call: once an inbound caller is classified as a live human, the user is offered the call, and answering bridges the caller to the user. What is not yet delivered is the experience on the user's device: a locked or backgrounded phone does not ring, the user cannot answer, and no two-way audio is established. This specification defines that end-to-end device behavior — the incoming call is presented on the device, the user answers or declines it, and an answered call carries two-way audio — so that a user can actually take a screened call on a physical Android phone.

## Users / Actors

- **Registered user**: the account holder who receives, answers, and speaks on the screened call, from any device state (foreground, backgrounded, or locked).
- **External caller**: the party already being screened and held, who is connected to the user when the user answers.
- **System**: the device and the backend that together present the offer and connect the audio.

## User Stories

- US-1: As a registered user, I want my locked or backgrounded phone to ring when a screened call is offered, so that I can answer a real person's call without opening the app first.
- US-2: As a registered user, I want to answer or decline the offered call from the incoming-call screen, so that I decide with one action.
- US-3: As a registered user, I want to hear the caller and be heard by them once I answer, so that the call is a real conversation.
- US-4: As a registered user, I want to see a normal in-call screen with the caller number and a running duration once I answer, so that I know the call is live.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN a screened call is offered to the user, THE SYSTEM shall present the device's system incoming-call screen with an answer action and a decline action.
- RF-2: THE SYSTEM shall present the system incoming-call screen whether the app is in the foreground, backgrounded, or the device is locked.
- RF-3: WHILE the system incoming-call screen is presented, THE SYSTEM shall allow the user to answer without unlocking the device.
- RF-4: WHEN the user activates the answer action, THE SYSTEM shall connect bidirectional call audio between the user and the caller.
- RF-5: WHEN the bidirectional call audio is connected, THE SYSTEM shall display the app's in-call screen showing the normalized E.164 caller number and a running call duration.
- RF-6: WHEN the user activates the answer action, THE SYSTEM shall dismiss the system incoming-call screen.
- RF-7: WHEN the user activates the decline action, THE SYSTEM shall end the call and dismiss the system incoming-call screen.
- RF-8: IF the user does not answer or decline within the offer window, THEN THE SYSTEM shall dismiss the system incoming-call screen and record the call as missed.
- RF-9: IF the caller terminates the call before the user decides, THEN THE SYSTEM shall dismiss the system incoming-call screen.
- RF-10: IF the bidirectional call audio cannot be connected after the user answers, THEN THE SYSTEM shall inform the user of the connection failure, and the caller shall proceed to the unanswered path.
- RF-11: IF the device cannot present the system incoming-call screen, THEN THE SYSTEM shall present the app's in-app offer screen with an answer action and a decline action.
- RF-12: THE SYSTEM shall present at most one incoming-call surface per offered call, even when the offer is delivered over more than one transport.
- RF-13: IF the user activates the answer action more than once for the same call, THEN THE SYSTEM shall connect the call only once.
- RF-14: WHILE no user is signed in on the device, THE SYSTEM shall not present an incoming-call surface for any offered call.

## Non-Functional Requirements

- RF-15: THE SYSTEM shall establish the bidirectional call audio within 2.0 seconds (2,000 milliseconds) of the user activating the answer action.
- RF-16: THE SYSTEM shall present the system incoming-call screen, the in-app offer screen, the in-call screen, and any connection-failure feedback in Spanish (`Contestar`, `Rechazar`, `No se pudo conectar`), while preserving English for internal statuses and telemetry.
- RF-17: THE SYSTEM shall connect the call audio exclusively using the short-lived ephemeral credential of Spec 003, and shall never expose the master Telnyx API key to the device.
- RF-18: THE SYSTEM shall authenticate every answer and decline action so that one user cannot act on another user's call.

## Ring and Vibration

- RF-19: WHILE a call is offered, THE SYSTEM shall ring and vibrate according to the device's ringer mode and interruption state, both while the app is in the foreground and while it is backgrounded or the device is locked, and shall stop the ring when the offer is answered, declined, or expires.

## Edge Cases

- **App force-stopped by the user**: no incoming-call surface can be presented; the offer expires and the call follows the unanswered path (Spec 009 RF-8).
- **Offer arrives while the app is in the foreground**: the same system incoming-call screen is presented, not only the in-app offer screen.
- **Offer delivered over both the live channel and the push channel**: the user sees exactly one incoming-call surface (RF-12).
- **Answer activated as the offer window expires or the caller hangs up**: the outcome is final once written; the later action is a no-op (Spec 009 RF-15).
- **Device lacks the capability to present the system incoming-call screen**: the in-app offer screen is shown instead (RF-11).
- **Device is locked with the screen off when the offer arrives**: the system incoming-call screen wakes the device and is answerable (RF-2, RF-3).
- **Two calls offered to the same user concurrently**: each call is presented and concluded with its own outcome (Spec 009 RF-13).
- **User answers, then the device screen locks**: the call is not guaranteed to persist; see Out of Scope.
- **User is signed out while an offer is being presented**: the offer is dismissed and no call is connected (RF-14).
- **Device is in silent mode**: the offer vibrates without sound, which is what a
  normal incoming call does; the app never forces the ringer on (RF-19).
- **User leaves the app while the in-app offer is ringing**: the offer is posted as
  a notification (Answer, Decline, full-screen intent), so the call stays
  answerable; it is posted once, and it is dismissed with the offer (RF-19).
- **Do Not Disturb is on**: the offer is silent unless the user has allowed it. The
  app does not request notification-policy access to bypass DND (RF-19).
- **Ringer muted by the user per channel**: irrelevant to the ring, because the app
  plays the ringtone and the vibration itself rather than through a notification
  channel (RF-19).

## Out of Scope

- **Native speaker routing.** The in-call speaker toggle of Spec 008 RF-9 and RF-10 remains a policy-only control in this iteration; it does not switch the native audio output route. Deferred to a later iteration.
- **Foreground service sustaining an answered call across screen lock or backgrounding.** Spec 009 RF-20 requires the call to survive the device screen locking; this iteration does **not** implement that, so an answered call may end when the app is backgrounded or the screen locks. This explicitly defers Spec 009 RF-20 for the current iteration; Spec 009 remains the authority for the requirement itself.
- **Conversational assistant screening.** No TTS voice assistant and no STT question-and-answer (already deferred in Spec 009).
- **Outbound calling** from the handset; the virtual number is inbound-only for screening.
- **Changing the screening verdicts.** This spec consumes the Spec 005 and Spec 006 outcomes.
- **iOS.** Android only, per AGENTS.md §10.

## Completion Criteria

- On a physical Android phone: with the device locked, a call placed to the user's Telnyx virtual number presents the system incoming-call screen; the user answers and holds a two-way conversation with the caller.
- The decline, offer-timeout, and caller-hangup paths each dismiss the incoming-call screen.
- The offer rings and vibrates in the foreground and in the background, and the ring
  stops on answer, on decline, and at the offer deadline (RF-19).
- The in-app offer screen appears instead when the system incoming-call screen cannot be presented.
- Exactly one incoming-call surface is shown per offered call, and the call is connected at most once.
- The app's in-call screen shows the caller number and a running duration once connected.
- Automated tests verify the device-side orchestration of the paths above; the on-device audio conversation is demonstrated manually.

## Open Questions

- [NEEDS CLARIFICATION: This iteration defers Spec 009 RF-20, so an answered call is not guaranteed to survive the device screen locking or the app being backgrounded. Confirm this regression from Spec 009 is acceptable for now, or whether the foreground service must be included.]
