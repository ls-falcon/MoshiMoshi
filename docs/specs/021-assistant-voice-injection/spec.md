# Spec 021 — Assistant Voice Injection During Screening

## Context and Objective

During screening the user can only accept, reject or send the call to voicemail. Sometimes they need the
assistant to *say* something: ask who is calling, or tell the caller to try later. This spec lets the
user speak through the assistant — with fixed quick replies or free text — without taking the call over
and without losing the screening session.

## Users / Actors

- **User on the screening screen**: chooses a quick reply or types a message.
- **Caller**: hears the phrase in the assistant's voice.
- **System**: validates, sanitizes, synthesizes and keeps the answer window open.

## User Stories

- US-1: As a user in screening, I want quick-reply buttons so the assistant says a standard phrase to the
  caller without me typing.
- US-2: As a user in screening, I want to type a message so the assistant reads a specific instruction to
  the caller.
- US-3: As a user, I want my phrase to be heard immediately even when the assistant was mid-sentence.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHILE a call is in screening, THE SYSTEM shall present a set of quick replies and a free-text field.
- RF-2: THE SYSTEM shall offer at least the quick replies "Llame más tarde" and "¿De parte de quién?".
- RF-3: WHEN the user selects a quick reply, THE SYSTEM shall synthesize its text on the active call.
- RF-4: WHEN the user submits free text, THE SYSTEM shall synthesize it on the active call.
- RF-5: WHEN the user submits text while the assistant is speaking, THE SYSTEM shall stop the current
  utterance before synthesizing the submitted text.
- RF-6: WHEN an informational phrase ends, THE SYSTEM shall not repeat the question it interrupted; the caller
  keeps the floor.
- RF-7: WHEN a terminal phrase ends, THE SYSTEM shall hand the call to the voicemail flow.
- RF-8: THE SYSTEM shall treat "Llame más tarde" as terminal and every other quick reply as informational.
- RF-9: WHILE a phrase is awaiting the caller's reply, THE SYSTEM shall refuse another submission and report
  that it must wait for the reply.
- RF-10: IF the call is not in screening, THEN THE SYSTEM shall refuse the submission and report it,
  without altering the call.
- RF-11: THE SYSTEM shall trim, collapse whitespace and remove control characters from free text before
  synthesis.
- RF-12: IF the sanitized free text is empty or longer than 100 characters, THEN THE SYSTEM shall reject it
  and state the limit.
- RF-13: THE SYSTEM shall synthesize the phrase in Spanish with the assistant's configured voice.
- RF-14: THE SYSTEM shall not include the user's phrase in the caller's transcript and shall not attribute
  it to the caller.
- RF-15: WHEN a phrase has been submitted, THE SYSTEM shall show it on the screening screen as sent.
- RF-16: IF synthesis fails, THEN THE SYSTEM shall report the failure and keep the screening active.
- RF-17: IF the requester is not the owner of the call, THEN THE SYSTEM shall refuse the submission.
- RF-18: THE SYSTEM shall present the quick replies, the field and all feedback in Spanish.
- RF-22: THE SYSTEM shall accept a submission only while the reason stage is active, and shall refuse it while
  the name question is being asked or answered. The name stage is mandatory and cannot be overridden from the
  screening screen.
- RF-23: WHEN an informational phrase interrupts the reason question, THE SYSTEM shall open the reason answer
  window without speaking the question again.
- RF-24: THE SYSTEM shall consider the caller's reply complete only after the phrase has ended and at least one
  caller transcript fragment has arrived, or after 10 seconds of silence once the phrase has ended — the user
  may then speak again. A fragment that arrives while the phrase is still playing does not complete the reply on
  its own.
- RF-25: IF live transcription is unavailable, THEN THE SYSTEM shall not wait for a caller's reply before
  accepting another submission.

## Non-Functional Requirements

- RF-19: THE SYSTEM shall begin synthesizing within 1 second of the submission at the 95th percentile.
- RF-20: THE SYSTEM shall not persist free text beyond the call.
- RF-21: THE SYSTEM shall never inject audio before the call is answered or into a call that is not in
  screening.

## Edge Cases

- **Call ends while the phrase is being synthesized**: the call is recorded under its terminal outcome and
  no error is surfaced.
- **Text submitted during the mailbox**: refused (RF-10); the mailbox is not a screening session.
- **Repeated identical quick reply**: refused until the caller replies, not queued or replaced (RF-9).
- **Text that is only emoji or punctuation**: empty after sanitization, refused (RF-12).
- **Interruption while the caller is answering**: the caller keeps the floor after the phrase; the question is
  not repeated (RF-6), and the answer window stays open (RF-23).
- **Submission during the name question**: refused (RF-22). Decline and Voicemail remain available, so the user
  is never blocked from ending the call.
- **Live transcription unavailable**: the reply never arrives, so the wait is not applied (RF-25).

## Out of Scope

- Choosing a voice or a language other than the assistant's.
- User-editable quick replies.
- Injection during an answered call, or from the in-call screen.
- Transcribing the user's own speech.

## Completion Criteria

- RF-1 through RF-25 verified by automated tests.
- A manual call where the reason question is interrupted: the caller hears the phrase and no repeat, and the
  transcript keeps growing.
- A manual call where a second phrase is refused until the caller replies.
- A manual call where a phrase is refused during the name question.
- A manual call where "Llame más tarde" ends in the mailbox.
- No two utterances ever overlap.

## Open Questions

- None.
