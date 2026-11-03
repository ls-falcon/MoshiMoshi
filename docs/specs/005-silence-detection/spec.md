# Spec 005 — Initial Silence Detection and Hangup

> **Superseded in place (2026-10-29).** The VAD pipeline this spec described is removed: the
> microphone-level gate was unreachable once the assistant became the only screening path, and the
> assistant already detects silence from its own transcription. The requirement — silent dials must not
> disturb the user — is kept and re-expressed below against the machinery that exists.

## Context and Objective

Abandoned predictive dials and silent connections are a large share of unwanted calls. Answering them
and ringing the user is a needless interruption, and recording them as ordinary calls pollutes the
history.

The system answers every unknown call with the assistant, which asks for a name and a reason. Silence is
therefore observable **without a separate audio pipeline**: if no transcription arrives, there is nothing
being said. Two windows cover it:

- the assistant's own answer window (5 s) and phantom-silence window (10 s), already implemented in
  `AssistantScreeningService`, and
- Telnyx Deepfake Detection's `silence_timeout` classification, as a cloud-side safety net for a call
  where no audio is ever analysable at all.

The raw media stream the old design consumed is no longer captured, so no audio is stored at any point.

## Users / Actors

- **Registered user**: the account holder protected from silent-call interruptions.
- **Call originator**: the external party, human or dialer.
- **System**: the assistant screening pipeline and the Telnyx classification webhook.

## User Stories

- US-1: As a registered user, I want silent calls terminated automatically, so that I am not disturbed by
  calls where nobody speaks.
- US-2: As a registered user, I want phantom calls logged without ringing or a push notification, so that
  my peace of mind is preserved.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN an unknown inbound call is answered, THE SYSTEM shall run the assistant, which speaks first
  and opens an answer window.
- RF-2: IF no transcription fragment is received within the answer window, THEN THE SYSTEM shall close the
  window as unanswered and continue to the phantom-silence window.
- RF-3: IF no transcription fragment is received at all within the phantom-silence window, THEN THE SYSTEM
  shall terminate the call and record `final_status = 'PHANTOM_SILENCE'`.
- RF-4: WHEN Telnyx reports `silence_timeout` for a call that is still open, THE SYSTEM shall treat it as
  audible silence and record `final_status = 'PHANTOM_SILENCE'` if the call is still live.
- RF-5: IF a call is terminated as `'PHANTOM_SILENCE'`, THEN THE SYSTEM shall not ring the device, push a
  notification, or present an offer.
- RF-6: IF the caller hangs up while a silence window is open, THEN THE SYSTEM shall record
  `final_status = 'CALLER_ABANDONED'` instead of `'PHANTOM_SILENCE'`.
- RF-7: THE SYSTEM shall evaluate both silence windows independently per call, from the instant the
  assistant starts speaking.
- RF-8: THE SYSTEM shall never capture, persist or transmit raw call audio; silence is inferred from
  transcription and from the vendor classification only.
- RF-9: IF transcription or classification is unavailable or fails, THEN THE SYSTEM shall fall through to
  normal screening rather than hanging up on a caller who may be real.

## Non-Functional Requirements

- RF-10: THE SYSTEM shall keep the answer window at 5 seconds and the phantom-silence window at 10 seconds,
  matching `AssistantScreeningService`.
- RF-11: THE SYSTEM shall request the vendor classification with a 45-second `timeout` and a 60-second
  `rtp_timeout`, so the window outlives the assistant prompt and the caller's response before a
  `silence_timeout` can be reported.
- RF-12: THE SYSTEM shall keep silence handling outside the 300 ms normative pre-answer budget: it runs
  after answer, in the assistant path.
- RF-13: THE SYSTEM shall present user-facing labels in Spanish (`Llamada silenciosa / fantasma`), while
  internal statuses stay English.

## Edge Cases

- **Speech begins just before the window closes**: the fragment resets the window, under RF-2.
- **Caller says only "¿Aló?" and nothing else**: the fragment is a transcription, so the call is *not*
  phantom; the assistant continues to the reason question and normal screening applies.
- **Transcription arrives after `silence_timeout`**: the vendor verdict was a timeout, not a lie; the
  call is recorded as phantom only if nothing was transcribed at all.
- **Vendor error (`detection_timeout`, `dfd_*`)**: treated as "no verdict", never as silence (RF-9).
- **Caller hangs up during a window**: `CALLER_ABANDONED` wins (RF-6).
- **Whitelisted or `DIRECT_RING` call**: not screened, so this spec does not apply.

## Out of Scope

- Synthetic-voice classification (Spec 006).
- Raw audio capture, media streaming and DSP: removed, not deferred.
- Normative pre-answer blocking: prefixes (Spec 007) and personal lists (Spec 015).

## Completion Criteria

- Automated tests verify RF-1 through RF-13.
- A caller who never speaks is recorded `PHANTOM_SILENCE` and produces no offer, ring or push.
- A caller who hangs up mid-window is recorded `CALLER_ABANDONED`.
- No code path captures or stores call audio.

## Open Questions

- None.
