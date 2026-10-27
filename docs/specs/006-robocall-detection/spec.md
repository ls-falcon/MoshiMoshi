# Spec 006 — Pre-Recorded Audio Detection and Hangup

## Context and Objective

While silence detection (Spec 005) terminates abandoned predictive dials, unwanted telemarketing and spam campaigns frequently deploy pre-recorded audio, automated interactive voice response (IVR) broadcasts, and carrier dial tones. These calls present audio activity, bypassing silence gates. This specification defines the second-stage acoustic filter: analyzing incoming audio frames for repetitive spectral patterns, synthesizer artifacts, dial tones, and pre-recorded cadence. When automated audio is detected with at least 80% confidence, the call is terminated immediately without user disruption.

## Users / Actors

- **Registered user**: the account holder protected from automated marketing recordings.
- **Call originator**: the external party transmitting pre-recorded audio, dial tones, or live speech.
- **System**: the backend audio processing service analyzing acoustic frames and executing Telnyx call controls.

## User Stories

- US-1: As a registered user, I want pre-recorded spam messages and robo-broadcasts terminated immediately, so that automated advertising never rings my phone.
- US-2: As a registered user, I want robocall terminations logged silently in my call history without ringing or vibrating my phone.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN an inbound call passes initial silence detection by exhibiting speech, THE SYSTEM shall analyze the incoming speech audio stream for dual-tone multi-frequency (DTMF) dial tones and acoustic recording patterns.
- RF-2: IF continuous dial tones or fax/carrier tones are detected in the call audio, THEN THE SYSTEM shall terminate the call immediately via Telnyx Call Control.
- RF-3: WHEN audio analysis yields a pre-recorded speech confidence score at or exceeding 0.80 (80%), THE SYSTEM shall terminate the call immediately.
- RF-4: WHEN a call is terminated due to dial tones or pre-recorded speech detection, THE SYSTEM shall update the call record with `final_status` set to `'ROBOCALL_BLOCKED'` and record the detected confidence score.
- RF-5: IF a call is terminated as `'ROBOCALL_BLOCKED'`, THEN THE SYSTEM shall suppress all audible, vibration, and push notifications to the user.
- RF-6: THE SYSTEM shall cap acoustic analysis at a maximum duration of 3.0 seconds of speech; if the pre-recorded confidence score remains below 0.80 after 3.0 seconds, THE SYSTEM shall classify the caller as human and advance the session to virtual assistant screening.
- RF-7: IF the audio stream cannot be analyzed due to codec corruption, THEN THE SYSTEM shall treat the originator as human and advance the session to screening to prevent false-positive hang-ups on real users.
- RF-8: THE SYSTEM shall evaluate robocall classification independently for each inbound call session.
- RF-9: IF the caller disconnects while acoustic analysis is running, THEN THE SYSTEM shall abort the analysis cleanly, release audio buffers, and record the termination as `'CALLER_ABANDONED'`.

## Non-Functional Requirements

- RF-10: THE SYSTEM shall enforce an exact confidence threshold of 0.80 (80%) for automated audio classification.
- RF-11: THE SYSTEM shall enforce a maximum acoustic analysis window cap of 3.0 seconds of speech.
- RF-12: THE SYSTEM shall not count the acoustic classification time against the 300ms normative pre-answer filter budget, as it operates during active post-answer pre-screening.
- RF-13: THE SYSTEM shall never persist or store raw audio frames analyzed during this detection beyond the duration of the call.
- RF-14: THE SYSTEM shall present all client-facing UI messages, status badges, and history logs in Spanish (`Llamada automática / Grabación bloqueada`), while preserving English for internal database states.

## Edge Cases

- **Confidence score exactly 0.80**: Evaluated as pre-recorded audio under RF-3 and terminated immediately.
- **Short human greeting ("Hello? Can you hear me?")**: Evaluated as dynamic natural speech; score remains below 0.80 and proceeds to screening within 3.0 seconds under RF-6.
- **Background radio / TV audio in human call**: Acoustic classification models evaluate near-field dominant speech cadence; if conversational variation is present, the score remains below 0.80.
- **Caller disconnects during spectral FFT processing**: Aborted cleanly under RF-9 without issuing redundant hangup commands or throwing exceptions.

## Out of Scope

- Natural language understanding and semantic content analysis (handled in Spec 008).
- Live audio relay to the mobile app (handled in Spec 008).
- Voice biometric identification or speaker verification.
- Whitelist or blacklist routing rules (Specs 015 and 017) and prefix rules (Spec 007).

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-14.
- Dial tones trigger immediate hangup and update status to `'ROBOCALL_BLOCKED'`.
- Simulated audio with >=80% pre-recorded confidence triggers hangup with zero notifications.
- Audio with <80% confidence or speech reaching 3.0 seconds advances to screening.
- Verified absence of persisted audio recordings post-call.

## Open Questions

- None.
