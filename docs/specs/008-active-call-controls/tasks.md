# Tasks: Spec 008 — Active Call Establishment and Controls

Execution plan for caller ringback playback, lock-screen call notification dispatch, establishing bidirectional WebRTC audio within 2.0 seconds, implementing real-time call controls (<200ms latency), and managing session lifecycle.

---

### Task Dependency Graph

```
Task 1 (Caller Ringback Service) ──┐
Task 2 (Takeover Notifier Service) ┴──► Task 3 (Android Call Intent) ──┐
Task 4 (Backend Voice Bridge) ─────────────────────────────────────────┼──► Task 5 (Mobile WebRTC Bridge) ──► Task 6 (Active Call Screen)
                                                                       │                                           ▲
                                                                       │    Task 7 (Mute Control) ─────────────────┤
                                                                       │    Task 8 (Speaker Routing) ──────────────┤
                                                                       │    Task 9 (Hangup Executor) ──────────────┤
                                                                       │    Task 10 (Disconnect/Drop Handlers) ────┤
                                                                       └───────────────────────────────────────────┴──► Task 11 (E2E Tests)
```

---

- [ ] **Task 1: Implement Caller PBX Ringback Audio Player Service**
  - **Covers**: RF-2
  - **Scope**: In `apps/api/src/modules/telephony/services/call-comfort-audio.service.ts`, implement `playRingbackTone(callControlId: string)` using Telnyx Call Control (`playback_start` with standard ringback tone URL or audio loop). Stop playback immediately when the user accepts takeover or the call terminates.
  - **Estimated Time**: 20 min
  - **Done when**: Inbound caller hears continuous standard PBX ringback tone while takeover prompt is active; playback stops upon call answer or hangup.

- [ ] **Task 2: Implement Call Takeover Notification Dispatcher (WebSocket & FCM)**
  - **Covers**: RF-1
  - **Scope**: In `apps/api/src/modules/telephony/services/takeover-notification.service.ts`, emit a real-time event to the user's active WebSocket connection (foreground fast-path). Simultaneously dispatch a High-Priority Firebase Cloud Messaging (FCM) data payload with priority `high` and TTL `0` containing `callControlId`, caller number, and call start timestamp.
  - **Estimated Time**: 25 min
  - **Done when**: Test verifies WebSocket event fires to connected user in < 50ms, and FCM payload is constructed with priority `high` for background wake.

- [ ] **Task 3: Implement Android Full-Screen Incoming Call Intent in Expo Mobile App**
  - **Covers**: RF-1
  - **Scope**: In `apps/mobile/src/modules/telecom/call-intent.ts`, register a background messaging handler for FCM push. When an incoming takeover notification arrives while device is locked or backgrounded, launch an Android Full-Screen Activity (`ConnectionService` or Expo Module intent) presenting the incoming call takeover UI.
  - **Estimated Time**: 30 min
  - **Done when**: Background push on an Android test device wakes the lock screen and presents the takeover dialog without manual app unlock.

- [ ] **Task 4: Implement Backend WebRTC Voice Bridge Initiator Service**
  - **Covers**: RF-3, RF-4, RF-5, RF-17, RF-19
  - **Scope**: In `apps/api/src/modules/telephony/services/voice-bridge.service.ts`, implement `bridgeCallToUser(callControlId: string, userId: number)`. Validate ephemeral token from user. Issue Telnyx Call Control bridge or conference action linking the inbound caller leg with the user's WebRTC SIP connection. Complete handshake within 1,000ms.
  - **Estimated Time**: 30 min
  - **Done when**: Telnyx Call Control bridges caller and callee WebRTC legs over encrypted SRTP; invalid token throws 401 and halts bridge.

- [ ] **Task 5: Implement Mobile WebRTC Voice Bridge Connection Service (<2.0s)**
  - **Covers**: RF-3, RF-4, RF-5, RF-15, RF-17
  - **Scope**: In `apps/mobile/src/services/telephony/webrtc-call-manager.ts`, handle takeover acceptance. Present ephemeral token, answer WebRTC session, negotiate SDP/ICE candidates, and establish bidirectional audio. Complete total audio bridge in < 2.0 seconds from tap. Ensure ongoing calls persist past 1-hour token TTL.
  - **Estimated Time**: 30 min
  - **Done when**: Mobile client connects bidirectional WebRTC audio stream in < 2.0 seconds from user tap on Android dev client.

- [ ] **Task 6: Implement Mobile Active Call UI Screen**
  - **Covers**: RF-6, RF-20
  - **Scope**: In `apps/mobile/src/screens/call/ActiveCallScreen.tsx`, render active call UI with normalized E.164 caller number, call duration counter (updating every 1 second), and Spanish label `'Llamada en curso'`. Place controls for mute, speaker, and hangup.
  - **Estimated Time**: 25 min
  - **Done when**: Active call screen renders caller number, timer counts up accurately from 00:00, and action buttons are accessible.

- [ ] **Task 7: Implement Real-Time Microphone Mute / Un-Mute Control (<200ms)**
  - **Covers**: RF-7, RF-8, RF-16, RF-18, RF-20
  - **Scope**: In `webrtc-call-manager.ts` and `ActiveCallScreen`, implement microphone mute handler. Toggle `MediaStreamTrack.enabled = false` on outgoing audio tracks within 200ms. Ensure inbound caller audio continues playing. Update UI button text to `'Silenciar'` / `'Desactivar silencio'`.
  - **Estimated Time**: 20 min
  - **Done when**: Tapping mute silences outgoing microphone in < 200ms while inbound audio remains audible; unmuting restores audio in < 200ms.

- [ ] **Task 8: Implement Audio Output Routing Control (Earpiece vs Loudspeaker) (<200ms)**
  - **Covers**: RF-9, RF-10, RF-18, RF-20
  - **Scope**: In `apps/mobile/src/services/audio/audio-route-manager.ts`, implement speakerphone toggle using `react-native-incall-manager` or Android AudioManager Expo Module. Switch between earpiece (`STREAM_VOICE_CALL`) and loudspeaker within 200ms. Update UI label `'Altavoz'`.
  - **Estimated Time**: 25 min
  - **Done when**: Tapping speaker toggles audio routing between earpiece and speakerphone in < 200ms without audio distortion.

- [ ] **Task 9: Implement User Call Hangup Executor and Hardware Cleanup**
  - **Covers**: RF-11, RF-12, RF-18
  - **Scope**: In `webrtc-call-manager.ts`, when user taps `'Colgar'`, immediately terminate the WebRTC session, release microphone and speaker hardware, and emit Telnyx Call Control hangup action. Update backend `Call` record with `final_status = 'USER_ANSWERED'` and duration.
  - **Estimated Time**: 25 min
  - **Done when**: Tapping hangup terminates call instantly, frees audio hardware, and updates PostgreSQL `Call` status to `'USER_ANSWERED'`.

- [ ] **Task 10: Implement Caller Disconnect and Network Drop Termination Handlers**
  - **Covers**: RF-13, RF-14
  - **Scope**: In mobile call manager and backend event listener, handle external hangup and socket drop events. If caller hangs up first, display Spanish banner `'El interlocutor ha finalizado la llamada'`, close active call screen, and log caller termination. If network drops, terminate WebRTC gracefully with `'Llamada finalizada por pérdida de red'`.
  - **Estimated Time**: 20 min
  - **Done when**: External caller hangup cleanly closes call screen on mobile; network loss terminates session without leaving orphaned active call UI.

- [ ] **Task 11: Automated Unit and Integration Test Suite for Spec 008**
  - **Covers**: RF-1 through RF-20
  - **Scope**: Implement `apps/api/test/telephony/active-call.e2e-spec.ts` and mobile unit tests. Test ringback playback, takeover dispatch, WebRTC bridge within 2.0s, mute/unmute within 200ms, speaker route toggle within 200ms, and hangup updating status to `'USER_ANSWERED'`.
  - **Estimated Time**: 30 min
  - **Done when**: 100% of test assertions pass green for all Spec 008 functional and performance requirements.
