# Spec 021 — Assistant Voice Injection During Screening

## Context and Objective

During screening the user can only accept, reject or send the call to voicemail. Sometimes they need the
assistant to *say* something: ask who is calling, or tell the caller to try later. This spec lets the
user speak through the assistant — with fixed quick replies or free text — without taking the call over
and without losing the screening session.

## Users / Actors

- **User on the screening screen**: chooses a quick reply or types a message.
- **Caller**: hears the phrase in the assistant's voice.
- **System**: validates, sanitizes, synthesizes and resumes the script.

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
- RF-6: WHEN an informational phrase ends, THE SYSTEM shall resume the screening script by repeating the
  question that was interrupted.
- RF-7: WHEN a terminal phrase ends, THE SYSTEM shall hand the call to the voicemail flow.
- RF-8: THE SYSTEM shall treat "Llame más tarde" as terminal and every other quick reply as informational.
- RF-9: IF the user submits text before the previous phrase ends, THEN THE SYSTEM shall discard the pending
  phrase and synthesize only the most recent submission.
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

## Non-Functional Requirements

- RF-19: THE SYSTEM shall begin synthesizing within 1 second of the submission at the 95th percentile.
- RF-20: THE SYSTEM shall not persist free text beyond the call.
- RF-21: THE SYSTEM shall never inject audio before the call is answered or into a call that is not in
  screening.

## Edge Cases

- **Call ends while the phrase is being synthesized**: the call is recorded under its terminal outcome and
  no error is surfaced.
- **Text submitted during the mailbox**: refused (RF-10); the mailbox is not a screening session.
- **Repeated identical quick reply**: the pending phrase is replaced, not queued (RF-9).
- **Text that is only emoji or punctuation**: empty after sanitization, refused (RF-12).
- **Interruption while the caller is answering**: the assistant's question is repeated afterwards (RF-6),
  so the caller is never left without context.

## Out of Scope

- Choosing a voice or a language other than the assistant's.
- User-editable quick replies.
- Injection during an answered call, or from the in-call screen.
- Transcribing the user's own speech.

## Completion Criteria

- RF-1 through RF-21 verified by automated tests.
- A manual call where the assistant is interrupted mid-question, the phrase is heard, and the question is
  repeated.
- A manual call where "Llame más tarde" ends in the mailbox.
- No two utterances ever overlap.

## Open Questions

- None.
