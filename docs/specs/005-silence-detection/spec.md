# Spec 005 — Initial Silence Detection and Hangup

## Context and Objective

A significant portion of incoming spam, predictive dialer, and telemarketing calls are abandoned or silent dials where no human agent speaks upon connection. Answering these calls and ringing the user's mobile device causes needless cognitive interruption. This specification defines the Voice Activity Detection (VAD) silence gate: when the system answers an incoming call for pre-screening, it evaluates the initial audio stream. If continuous silence persists for 2.5 seconds, the call is classified as an abandoned phantom call and immediately terminated without alerting the user.

## Users / Actors

- **Registered user**: the account holder protected from phantom call interruptions.
- **Call originator**: the external party placing the call (automated dialer or human).
- **System**: the backend telephony service running VAD on the audio stream and issuing Telnyx call hangup commands.

## User Stories

- US-1: As a registered user, I want silent dialer calls terminated automatically within seconds, so that I am not disturbed by calls where no one speaks.
- US-2: As a registered user, I want phantom calls logged silently in my history without triggering rings or push notifications, so that my peace of mind is preserved.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN the system answers an inbound call for screening, THE SYSTEM shall immediately begin capturing the incoming audio stream.
- RF-2: WHEN audio capture begins, THE SYSTEM shall evaluate the audio frame stream for human speech using Voice Activity Detection (VAD).
- RF-3: IF no human speech is detected for a continuous duration of 2.5 seconds from answer, THEN THE SYSTEM shall terminate the call via Telnyx Call Control.
- RF-4: WHEN a call is terminated due to exceeding the 2.5-second silence threshold, THE SYSTEM shall update the call record with `final_status` set to `'PHANTOM_SILENCE'`.
- RF-5: IF a call is classified and terminated as `'PHANTOM_SILENCE'`, THEN THE SYSTEM shall suppress all audible, vibration, and push notifications to the user.
- RF-6: IF human speech is detected before the 2.5-second silence threshold elapses, THEN THE SYSTEM shall halt the silence gate and forward the captured speech audio buffer immediately to robocall detection and screening.
- RF-7: IF the incoming audio stream drops or fails during VAD evaluation, THEN THE SYSTEM shall treat the frame drop as silence and terminate the call once the 2.5-second limit is reached.
- RF-8: IF the call originator terminates the call before the 2.5-second threshold expires, THEN THE SYSTEM shall record the call with `final_status` set to `'CALLER_ABANDONED'`.
- RF-9: THE SYSTEM shall evaluate the 2.5-second silence threshold independently for each inbound call session.

## Non-Functional Requirements

- RF-10: THE SYSTEM shall enforce the silence threshold at exactly 2.5 seconds (2,500 milliseconds).
- RF-11: THE SYSTEM shall treat the 2.5-second VAD evaluation as an asynchronous post-answer gate that is independent of the 300ms normative pre-answer filter budget.
- RF-12: THE SYSTEM shall never persist or store raw audio frames captured during the VAD evaluation beyond the call lifecycle.
- RF-13: THE SYSTEM shall present all client-facing UI messages, status badges, and history logs in Spanish (`Llamada silenciosa / fantasma`), while preserving English for internal database states.

## Edge Cases

- **Speech begins right at the boundary (e.g. 2.45s)**: Evaluated as speech detected under RF-6; the call is preserved and advanced to robocall classification with the captured buffer.
- **Ambient background noise or music without speech**: VAD filters out stationary background noise; if no human vocal formant is detected within 2.5 seconds, the call is terminated as `'PHANTOM_SILENCE'`.
- **Brief cough or single click**: VAD sensitivity thresholds distinguish transient line clicks from sustained human speech; isolated clicks do not reset the silence timer.
- **Caller hangs up within 1 second**: Terminated by caller; recorded under RF-8 as `'CALLER_ABANDONED'` rather than `'PHANTOM_SILENCE'`.

## Out of Scope

- Pre-recorded voice and robocall pattern classification (specified in Spec 006).
- Live audio streaming to the mobile client and screening transcriptions (specified in Spec 008).
- Normative pre-answer blocking: prefixes (Spec 007) and personal allow and block
  lists (Specs 015 and 017).

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-13.
- Simulated silent audio stream triggers call hangup at exactly 2.5 seconds.
- Call record is updated with `final_status = 'PHANTOM_SILENCE'` and duration <= 3 seconds.
- No push notification or ringing event is sent to the mobile client for silent calls.
- Simulated human speech at 1.5 seconds halts silence hangup and triggers handoff to robocall analysis.

## Open Questions

- None.
