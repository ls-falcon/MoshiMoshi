# Spec 018 — Assistant Screening and Live Transcription

## Context and Objective

When an unknown number survives the first-level filters, the call currently reaches the user
with no information about who is calling or why. This spec adds a virtual assistant that answers
those calls in the background, verifies that the caller knows the recipient's name, asks for the
reason, and streams the transcription to the user's screen in real time, so the user can decide
whether to take the call without answering it themselves.

The assistant is advisory in this iteration: it gathers information and presents it; the routing
decision remains the user's, taken from the screening surface.

## Users / Actors

- **Registered user**: the recipient who watches the live transcription and decides.
- **External caller**: the party whose speech is transcribed.
- **System**: the cloud service that answers, synthesises speech, transcribes audio, and
  delivers text to the device.

## User Stories

- US-1: As a registered user, I want the assistant to answer unknown calls that pass the initial
  filters, so that the caller is greeted and asked for the recipient's name without me picking up.
- US-2: As a registered user, I want to be warned when the caller does not know my name, so that
  I can treat the call with appropriate caution.
- US-3: As a registered user, I want to read the caller's transcribed reason in real time, so
  that I can judge whether the call is worth taking.
- US-4: As a registered user, I want to accept or reject the call from the screening surface
  based on the transcription, so that I take control only when the reason is relevant.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN an inbound call from a number absent from both personal lists and not covered by a
  blocked prefix reaches the screening stage, THE SYSTEM shall answer the call on behalf of the
  user.
- RF-2: WHEN the call is answered for screening, THE SYSTEM shall play a spoken greeting that
  asks the caller for the first and last name of the person they are trying to reach.
- RF-3: WHEN the caller answers the name question, THE SYSTEM shall compare the transcribed
  answer against the recipient's profile name and record whether they match.
- RF-4: THE SYSTEM shall treat the name-match result as advisory: a mismatch shall be shown as a
  warning on the screening surface and shall not by itself terminate, reject, or reroute the call.
- RF-5: WHEN the name question has been answered, THE SYSTEM shall ask the caller for the reason
  for the call. The answer counts as complete as soon as the transcript matches the profile name, after a
  short grace that absorbs a trailing fragment; if it never matches, the answer window closes the stage
  instead.
- RF-6: WHILE the caller answers the reason question, THE SYSTEM shall stream their audio to a
  speech recognition engine.
- RF-7: WHEN the speech recognition engine produces text, THE SYSTEM shall deliver it to the
  device of the owner of the destination virtual number.
- RF-8: THE SYSTEM shall render each delivered text fragment on the screening surface within 1.5
  seconds of the caller beginning to speak it, measured at the 95th percentile.
- RF-9: THE SYSTEM shall display the transcription progressively, appending fragments in the
  order they are produced.
- RF-10: THE SYSTEM shall display the name-match result (match or mismatch) on the screening
  surface alongside the transcription.
- RF-11: THE SYSTEM shall not start the assistant for a whitelisted, blacklisted, or
  prefix-blocked number.
- RF-12: THE SYSTEM shall present an Accept action and a Reject action on the screening surface
  while the assistant is active.
- RF-13: WHEN the user activates Reject, THE SYSTEM shall terminate the call immediately and
  shall not transfer it to the device.
- RF-14: WHEN the user activates Accept, THE SYSTEM shall disconnect the assistant and transfer
  the call to the device so that two-way audio continues between caller and user.
- RF-15: IF the caller terminates the call before the user decides, THEN THE SYSTEM shall stop
  the transcription, close the screening surface, and record the call without transferring it.
- RF-16: IF the user does not decide within the screening window, THEN THE SYSTEM shall conclude
  the call as missed and shall not transfer it.
- RF-17: THE SYSTEM shall not show a screening transcript for a whitelisted or blacklisted call.
- RF-18: THE SYSTEM shall persist the name-match result and the full transcription captured so
  far with the call, and shall not store the call audio.
- RF-18a: WHEN the screening ends because the user accepts, rejects, the caller hangs up, or
  phantom silence drops the call, THE SYSTEM shall persist the transcript captured up to that
  point.
- RF-18b: THE SYSTEM shall expose a persisted screening transcript only to the owner of the
  call it belongs to.
- RF-19: THE SYSTEM shall present the screening surface, the transcription, the name-match
  warning, the actions, and all user-facing messages in Spanish, while preserving English for
  internal statuses and telemetry.
- RF-20: THE SYSTEM shall not use the transcription, the name-match result, or the assistant
  result to alter call routing beyond the Accept/Reject actions above.

## Non-Functional Requirements

- RF-21: THE SYSTEM shall not delay the start of screening beyond the 300 ms normative filter
  budget; the assistant and transcription run after the call is answered.
- RF-22: THE SYSTEM shall perform at most one speech recognition session per call.
- RF-23: THE SYSTEM shall authenticate and authorise access to the transcription so that only
  the owner of the destination virtual number sees it.

## Edge Cases

- **Caller gives a name that the STT misrecognises**: the mismatch is shown as a warning, but
  the call is still offered and the user decides.
- **Caller stays silent**: no transcription is produced; the screening surface shows an empty
  transcript and the user may still accept or reject.
- **Caller speaks a language the engine cannot transcribe**: the transcript may be empty or
  garbled; the call is still offerable and the user decides.
- **Caller hangs up mid-transcription**: the transcript captured so far is persisted with the
  call; the call is recorded without transfer.
- **User accepts while the caller is still speaking**: the assistant is disconnected and the
  call transfers; the in-progress fragment is not delivered.
- **User rejects while the caller is still speaking**: the call is terminated immediately.
- **Second inbound call arrives during screening**: each call is screened and decided
  independently.
- **Transcription delivery is delayed beyond 1.5 seconds**: the fragment is still delivered when
  it arrives; screening is not blocked by the delay.
- **Name question never answered**: the reason question is not asked and no transcription is
  produced; the user may still accept or reject.

## Out of Scope

- The assistant's persona, voice, or conversation beyond the two questions (name, reason) and
  transcription capture.
- Voicemail capture, transcription, playback, and notification (a future spec).
- Acting on the transcription or the name-match result automatically: no keyword blocking, no
  risk scoring from text, no auto-reject on mismatch.
- Multi-language transcription beyond the engine's default.
- Persisting call audio. Transcripts, the name-match result, and the assistant's prompt text
  are persisted with the call; the audio is not.
- iOS (Android only, per AGENTS.md §10).

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-23.
- A non-listed call is answered by the assistant, greeted with the name question, and its
  transcription and name-match result are shown live on the device.
- Accept transfers the call to two-way audio; Reject terminates it.
- Caller hangup and timeout conclude the call without transfer.
- Listed and prefix-blocked numbers never reach the assistant.
- A name mismatch is shown as a warning and does not by itself end the call.
- The full transcript and the name-match result are persisted with the call and readable only
  by its owner.

## Open Questions

- None. The advisory name-match, the always-notify policy, and the single greeting are
  recorded here.
