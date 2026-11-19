# Spec 008 — Active Call Establishment and Controls

## Context and Objective

When an inbound call passes initial silence (Spec 005) and robocall acoustic gates (Spec 006), it is classified as a live human caller. This specification defines how the registered user takes over the active call from the mobile application. The user establishes a secure bidirectional WebRTC audio channel via Telnyx using their short-lived ephemeral token (Spec 003) and interacts with real-time call controls (microphone mute/unmute, speaker routing, and call termination).

## Users / Actors

- **Registered user**: the account holder answering and participating in the live voice call.
- **Call originator**: the external telephone caller connected to the user's virtual number.
- **System**: the backend WebRTC signaling service and mobile audio engine bridging caller and callee.

## User Stories

- US-1: As a registered user, I want to take over an active screened call from my app, so that I can converse directly with the caller.
- US-2: As a registered user, I want responsive call controls to mute my microphone, toggle the speaker, and hang up, so that I have standard telephony control.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN an inbound call is classified as live human speech, THE SYSTEM shall notify the user's client application to offer call takeover via WebSocket when in foreground, and via High-Priority FCM push notification triggering an Android full-screen incoming call intent when backgrounded or locked.

> **Superseded in mechanism by Spec 014.** The "full-screen incoming call intent" was
> replaced by a self-managed Android `ConnectionService` (system call screen), which
> is the only path that reliably rings and is answerable from the lock screen on
> Android 10+; and a realtime frame and an FCM push now converge on one surface
> (Spec 014 RF-12). The notification semantics (foreground = WebSocket,
> background/locked = push) are unchanged. See
> `docs/specs/014-incoming-call-answer/spec.md`.
- RF-2: WHILE the system prompts the user for call takeover, THE SYSTEM shall play a standard PBX ringback tone to the call originator.
- RF-3: WHEN the user accepts the call takeover, THE SYSTEM shall establish a bidirectional WebRTC audio session between the user's mobile device and the call originator within 2.0 seconds.
- RF-4: THE SYSTEM shall establish the WebRTC voice session exclusively using the short-lived ephemeral token specified in Spec 003, and shall never expose the master Telnyx API key to the client.
- RF-5: IF the presented ephemeral token is expired or invalid, THEN THE SYSTEM shall reject the voice bridge and inform the user of the connection failure.
- RF-6: WHEN the WebRTC voice session connects successfully, THE SYSTEM shall display the active call interface showing the normalized E.164 caller number and duration timer.
- RF-7: WHERE an active call session is connected, THE SYSTEM shall provide a microphone toggle control.
- RF-8: WHEN the user disables the microphone, THE SYSTEM shall stop sending outbound audio frames to the caller within 200 milliseconds while continuing to receive inbound caller audio.
- RF-9: WHERE an active call session is connected, THE SYSTEM shall provide an audio route toggle between device earpiece and loudspeaker.
- RF-10: WHEN the user switches the audio route, THE SYSTEM shall update the active audio output stream within 200 milliseconds.
- RF-11: WHEN the user terminates the call from the active call interface, THE SYSTEM shall immediately disconnect the Telnyx Call Control session and release audio hardware.
- RF-12: WHEN a call is concluded after user takeover, THE SYSTEM shall record the call with `final_status` set to `'USER_ANSWERED'`.
- RF-13: IF the call originator hangs up first, THEN THE SYSTEM shall terminate the WebRTC session, close the active call screen, and log the caller-initiated termination.
- RF-14: IF network connectivity drops while a voice session is connected, THEN THE SYSTEM shall terminate the call leg gracefully and notify the user of the network disconnection.
- RF-15: WHEN a voice session is connected, THE SYSTEM shall allow the ongoing call to persist until either party hangs up, even if the session duration outlives the initial 1-hour ephemeral token issuance window.
- RF-16: THE SYSTEM shall enforce that outbound audio and microphone streams are completely muted whenever the microphone control is set to disabled.

## Non-Functional Requirements

- RF-17: THE SYSTEM shall establish the bidirectional WebRTC audio bridge within 2.0 seconds (2,000 milliseconds) from user takeover tap.
- RF-18: THE SYSTEM shall execute call control actions (mute, un-mute, audio routing, hangup) within 200 milliseconds of user input.
- RF-19: THE SYSTEM shall transmit all WebRTC signaling over TLS 1.3/WSS and encrypt all media streams via SRTP.
- RF-20: THE SYSTEM shall present all client-facing UI messages, controls, and error notifications in Spanish (`Llamada en curso`, `Silenciar`, `Altavoz`, `Colgar`), while preserving English for internal database states and error codes.

## Edge Cases

- **Originator disconnects while user is connecting**: Handled gracefully under RF-13; the connection terminates cleanly and displays a notice that the caller disconnected.
- **Device locked / screen off**: The high-priority FCM push notification launches the Android Telecom / Full-Screen Incoming Call Intent under RF-1, allowing the user to accept without manually unlocking first.
- **Ephemeral token reaches 1 hour during long conversation**: The call remains uninterrupted until hangup under RF-15 because Telnyx validates tokens at initial handshake.
- **Rapid toggle of microphone mute**: Applied idempotently; state updates complete within 200ms and match the final user toggle under RF-8 and RF-16.
- **Bluetooth headset connected**: activating Altavoz releases the Bluetooth SCO route and forces the phone loudspeaker (RF-9); deactivating it clears the forced route and returns to the default output, which is the headset when one is still connected.
- **Simultaneous hangup by caller and callee**: State transitions are atomic; the call record transitions to `'USER_ANSWERED'` with no hanging orphaned audio channels.

## Out of Scope

- Speech-to-text live transcription display (handled in screening viewer specifications).
- Dialing outbound calls from the handset (the virtual number is inbound-only for screening in this iteration).
- Three-way conference calling and call transfer to external SIM numbers.
- In-call voicemail recording and audio message archival.

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-20.
- Simulated human caller takeover connects bidirectional WebRTC audio in < 2.0 seconds while playing ringback to caller prior to answer.
- Full-screen call intent triggers correctly for backgrounded/locked devices.
- Mute and loudspeaker switches apply within 200ms.
- User hangup terminates the Telnyx Call Control leg immediately.
- Call record updates with `final_status = 'USER_ANSWERED'` and accurate call duration.

## Open Questions

- None.
