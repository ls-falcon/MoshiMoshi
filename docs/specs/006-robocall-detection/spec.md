# Spec 006 — Pre-Recorded Audio Detection and Hangup

> **Superseded in place (2026-10-29).** The acoustic classifier described here is removed. Synthetic-voice
> detection is delegated to **Telnyx Deepfake Detection**, which runs on the carrier side against the same
> audio we no longer capture. The requirement — automated voices must not reach the user — is kept and
> re-expressed below against the vendor verdict.

## Context and Objective

Unwanted calls that carry audio are not caught by silence handling: a pre-recorded campaign speaks
immediately and an IVR plays prompts. What distinguishes the worst of them — cloned voices, cheap
synthetic agents — is that **the voice is not human**.

Telnyx classifies exactly that. It is enabled on the Answer command, runs during the call against the
remote party's audio, and returns one webhook with `result` (`real` / `fake` / `silence_timeout`),
`score` (0–1) and `consistency` (0–100 %). The call is cut when both the score and the consistency clear
the threshold; anything weaker annotates the offer so the user decides.

Human agents, IVRs and spam campaigns that are not synthetic are **not** covered by this spec: they speak
like people, they are screened by the assistant, and the user rejects them at the offer.

## Users / Actors

- **Registered user**: the account holder protected from synthetic callers.
- **Call originator**: the external party, possibly an AI voice.
- **System**: the assistant screening pipeline, the vendor classification and the Call Control hangup.

## User Stories

- US-1: As a registered user, I want calls with a synthetic voice terminated, so that cloning and scripted
  AI agents never reach me.
- US-2: As a registered user, I want a confident verdict to end the call silently, and an uncertain one to
  be shown to me rather than acted on, so that a real person is never hung up on by mistake.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN an unknown inbound call is answered for screening, THE SYSTEM shall request synthetic-voice
  detection for that call only, never for whitelisted or `DIRECT_RING` calls.
- RF-2: THE SYSTEM shall request detection with `timeout = 45` seconds and `rtp_timeout = 60` seconds.
- RF-3: WHEN a `call.deepfake_detection.result` arrives with `result = 'fake'`, `score >= 0.8` **and**
  `consistency >= 90`, THE SYSTEM shall hang up immediately and record
  `final_status = 'ROBOCALL_BLOCKED'`, storing `score` as the call's `robocall_confidence`.
- RF-4: WHEN a `fake` verdict falls below either threshold, THE SYSTEM shall keep the call and annotate
  the offer with the verdict, so the user decides.
- RF-5: WHEN a `result = 'real'` arrives, THE SYSTEM shall record the verdict on the screening record and
  continue normally.
- RF-6: WHEN a `result = 'silence_timeout'` arrives, THE SYSTEM shall apply Spec 005's silence rule.
- RF-7: IF a `call.deepfake_detection.error` arrives, THEN THE SYSTEM shall log it and continue screening;
  a detection failure shall never end a call or block the offer.
- RF-8: IF the Answer command carrying the detection option is rejected by the carrier, THEN THE SYSTEM
  shall retry the answer without the option and continue, so a vendor-parameter problem can never stop
  calls from being answered.
- RF-9: THE SYSTEM shall store the verdict, score and consistency on the screening record against the call.
- RF-10: THE SYSTEM shall deliver the verdict to the device as part of the screening update, so the offer
  can show it.
- RF-11: THE SYSTEM shall evaluate detection independently per call, using the carrier's one verdict per
  answered call.
- RF-12: THE SYSTEM shall not capture, persist or transmit call audio; the classification happens at the
  carrier and only the verdict crosses into this system.

## Non-Functional Requirements

- RF-13: THE SYSTEM shall treat a confident verdict as terminal within the same call, before the offer is
  answered.
- RF-14: THE SYSTEM shall present user-facing labels in Spanish (`Llamada automática / Grabación
  bloqueada`, plus a warning label for an uncertain verdict), while internal statuses stay English.
- RF-15: THE SYSTEM shall keep detection off the 300 ms normative pre-answer budget: it is a post-answer
  service.

## Edge Cases

- **`fake` with score 0.95 but consistency 60 %**: annotated, not hung up (RF-4): an inconsistent verdict
  is not evidence.
- **Verdict arrives after the user answered**: recorded and shown in the in-call screen; the call is not
  retroactively hung up.
- **Verdict never arrives**: the call proceeds exactly as if detection were disabled.
- **Detection disabled by configuration**: every RF above applies only when the feature is on; screening is
  unchanged.
- **Caller is a human with an unusual voice**: the thresholds are the guard; below them the user decides.

## Out of Scope

- Semantic content analysis (topics, keywords): not implemented.
- Human agents, IVRs and non-synthetic spam: screened, rejected by the user.
- Speaker identification or biometric verification.
- Whitelist, blacklist and prefix routing (Specs 007, 015, 017).

## Completion Criteria

- Automated tests verify RF-1 through RF-15.
- A confident `fake` verdict hangs up and records `ROBOCALL_BLOCKED` with the score.
- An uncertain verdict annotates the offer and keeps the call.
- An error or a silent classification never ends a call by itself.
- No module in the repository captures or analyses call audio.

## Open Questions

- None. The threshold (0.8 score, 90 % consistency) follows the vendor's guidance and is configurable.
