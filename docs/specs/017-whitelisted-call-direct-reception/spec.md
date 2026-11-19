# Spec 017 — Whitelisted Call Direct Reception

## Context and Objective

A whitelisted caller must never hear the virtual assistant: the call has to ring the
user's phone like a normal incoming call. Spec 014 establishes the answer path for
*screened* calls — an offer on screen, then a consent action, then the device leg.
Whitelisted calls short-circuit that: the cloud places the device leg as soon as the
call is signalled, the device presents it through the operating system's native
incoming-call interface, and the user's native accept is the consent. If the user
declines or does not answer, the caller is not cut off — they are handed to the
voicemail flow.

This spec owns that path and the minimal voicemail handoff it triggers. List
membership itself is owned by Spec 015.

## Users / Actors

- **Registered user**: the recipient of the whitelisted call.
- **Whitelisted caller**: the trusted party whose call rings the device directly.
- **System**: the cloud service that routes the call and the device that presents it
  natively and answers the call leg.

## User Stories

- US-1: As a registered user, I want my trusted contacts to ring my phone directly,
  so that they are never asked to talk to an assistant.
- US-2: As a registered user, I want to answer from the native incoming-call screen,
  so that I do not have to open the app.
- US-3: As a whitelisted caller, I want to be able to leave a message when the user
  declines or does not answer, so that my call is not lost.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN an inbound call arrives from a whitelisted number, THE SYSTEM shall
  place the device leg immediately at signaling, without invoking screening,
  speech-to-text, text-to-speech or the virtual assistant.
- RF-2: THE SYSTEM shall present a whitelisted call through the operating system's
  native incoming-call interface, with ringtone and vibration, whether the app is in
  the foreground, backgrounded, or the device is locked.
- RF-3: THE SYSTEM shall not connect the caller's audio before the user accepts the
  call in the native interface.
- RF-4: WHILE the native incoming-call interface is ringing, THE SYSTEM shall play a
  standard ringback tone to the caller.
- RF-5: WHEN the user accepts the call, THE SYSTEM shall connect two-way audio within
  2 seconds.
- RF-6: WHEN the user accepts the call, THE SYSTEM shall display the in-app in-call
  screen with the caller's normalized E.164 number and a running duration.
- RF-7: IF the user declines, THEN THE SYSTEM shall keep the caller connected, end
  the ringing, and hand the call to the voicemail flow.
- RF-8: IF the user does not answer within 30 seconds, THEN THE SYSTEM shall hand
  the call to the voicemail flow and dismiss the native interface.
- RF-9: WHEN a call is handed to the voicemail flow, THE SYSTEM shall run the mailbox defined by Spec 019,
  including its spoken Spanish greeting.
- RF-10: WHEN the recording ends because the caller hangs up or the 120-second
  maximum message duration is reached, THE SYSTEM shall store the voicemail with the
  caller's number and the recording duration, and end the call.
- RF-11: IF the voicemail recording cannot be stored, THEN THE SYSTEM shall end the
  call and record it as missed.
- RF-12: IF the device leg cannot be established (the device is unreachable, the
  dial fails, the call is refused, or another whitelisted call is already ringing or
  in progress), THEN THE SYSTEM shall hand the call to the voicemail flow instead of
  rejecting the caller.
- RF-13: IF the native incoming-call interface cannot be presented, THEN THE SYSTEM
  shall fall back to the in-app offer surface defined by Spec 014.
- RF-14: IF the caller hangs up before the user accepts, THEN THE SYSTEM shall
  dismiss the native interface and shall not record a voicemail.
- RF-15: IF the invitation is delivered more than once or the user accepts more than
  once, THEN THE SYSTEM shall connect the call only once.
- RF-16: THE SYSTEM shall record the call outcome as answered, declined-to-voicemail
  or missed-to-voicemail, and shall record it as answered only once the caller and the
  user are actually joined; a consent whose media path never came up shall be recorded
  as missed.
- RF-17: THE SYSTEM shall not present a whitelisted call as a screened call, shall
  not show a screening transcript for it, and shall not consume the screening offer
  deadline.
- RF-18: THE SYSTEM shall present the native interface title, the caller number, the
  in-call screen, and any failure feedback in Spanish.
- RF-19: IF the number leaves the whitelist while its call is ringing, THEN THE
  SYSTEM shall complete that call under the rules in force when it was routed.

## Non-Functional Requirements

- RF-20: THE SYSTEM shall initiate the device leg within 300 milliseconds of the
  inbound call being signalled.
- RF-21: THE SYSTEM shall connect two-way audio within 2 seconds of the user
  accepting the call, at the 95th percentile.
- RF-22: THE SYSTEM shall keep the whitelisted path free of assistant usage so that
  no speech synthesis, transcription or screening cost is incurred for it.
- RF-23: THE SYSTEM shall keep the call reachable for voicemail handoff after a
  decline or a ring timeout, even if the device leg failed.
- RF-24: THE SYSTEM shall retain no call audio beyond the duration of the call,
  except the voicemail recording the caller leaves.

## Edge Cases

- **Device unreachable at signaling**: the caller is handed to voicemail (RF-12)
  rather than rejected.
- **The user opens the app by tapping the call notification instead of answering**: the
  surface is the plain incoming-call one — number and the three actions — because no
  assistant is in a whitelisted call (RF-17). The screening transcript, the name result
  and the assistant's phrase controls must not appear.
- **The device leg ends before it ever answers** (the app drops the invitation, the
  device loses media, or the user dismisses it off-screen): the caller is still on the
  line, so the mailbox takes over under RF-12 and the call is recorded as missed under
  RF-16. The device leg ending must never end the caller with it, and the tap that
  consented is not a conversation.
- **User declines while the caller is already hanging up**: no voicemail is recorded
  and the call ends as missed (RF-11, RF-14).
- **Ring timeout fires while the user is accepting**: the first outcome that
  completes wins; the call connects at most once (RF-15).
- **Duplicate invitations from redelivered signalling**: ignored under RF-15; the
  native interface appears once.
- **Screen locked when the call arrives**: the native interface still rings (RF-2).
- **Whitelist removal during ringing**: the current call is unaffected (RF-19).
- **Number in both lists**: cannot occur (Spec 015 RF-7); if an inconsistent state is
  detected, the blacklist outcome applies and the call is rejected.
- **Voicemail storage full or unavailable**: the call ends and is recorded as missed
  (RF-11).
- **Two consecutive whitelisted calls**: each call is offered and concluded
  independently.
- **A second whitelisted call arrives while one is ringing or in progress**: the
  second call goes to voicemail (RF-12); no call waiting is offered.

## Out of Scope

- List administration, contact import and membership synchronization (Spec 015).
- Voicemail transcription, in-app voicemail list, playback and push notification
  (a future spec).
- Custom ringtones, per-contact ringtones and call waiting. A second simultaneous
  whitelisted call is sent to voicemail rather than offered as call waiting (RF-12).
- Screening, assistant interaction and the answer flow for non-whitelisted calls
  (Specs 009 and 014).
- Calls from blocked numbers, which are rejected before this flow (Spec 015).

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-24; the native
  interface and audio behaviour are demonstrated on a physical device.
- A whitelisted call rings the device natively with the app backgrounded and locked,
  and never reaches screening.
- Accepting connects two-way audio within 2 seconds; declining or not answering
  hands the caller to voicemail without cutting the call.
- The voicemail is stored with the caller's number and duration.
- An unreachable device still results in voicemail, not rejection.

## Open Questions

- None. The ring timeout is fixed at 30 seconds (RF-8), the message limit at 120
  seconds (RF-10), a second simultaneous whitelisted call goes to voicemail
  (RF-12), and the greeting is a tone (RF-9).
