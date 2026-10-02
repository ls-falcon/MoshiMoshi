# Tasks: Spec 005 — Initial Silence Detection and Hangup

Execution plan for capturing call audio streams, applying real-time Voice Activity Detection (VAD), enforcing the 2.5-second silence threshold, suppressing user notifications, and handing off detected speech.

---

### Task Dependency Graph

```
Task 1 (Telnyx Audio Forking Service) ──► Task 2 (VAD Stream Processor) ──┬──► Task 3 (2.5s Silence Timer & Hangup) ──► Task 4 (Record Updater & Suppressor) ──► Task 7 (E2E Tests)
                                                                          ├──► Task 5 (Speech Handoff to Robocall) ──────────────────────────────────────────┤
                                                                          └──► Task 6 (Early Disconnect Handler) ─────────────────────────────────────────────┘
```

---

- [ ] **Task 1: Implement Telnyx Call Answer and Media Forking Stream Service**
  - **Covers**: RF-1, RF-11, RF-12
  - **Scope**: In `apps/api/src/modules/telephony/services/call-streaming.service.ts`, implement call answer and media streaming using Telnyx Call Control (`call.answer` and `call.fork_media` or WebSocket audio stream). Direct audio frames (16kHz / 8kHz linear PCM or mu-law) to an internal streaming pipe. Ensure in-memory frames are discarded post-call.
  - **Estimated Time**: 25 min
  - **Done when**: Telnyx webhook answers call, initiates bidirectional audio streaming over WebSockets, and delivers raw audio chunks to an EventEmitter.

- [ ] **Task 2: Implement Real-Time Voice Activity Detection (VAD) Processor**
  - **Covers**: RF-2, RF-7, RF-10
  - **Scope**: Create `VadProcessorService` in `apps/api/src/modules/audio/services/vad-processor.service.ts` using `@ricky0123/vad-node` or WebRTC VAD bindings. Process 20ms audio frames, calculate vocal energy and speech probabilities, and filter out static background noise. Treat audio stream drops or empty buffers as silence.
  - **Estimated Time**: 25 min
  - **Done when**: Unit test with simulated audio frames distinguishes silence/background noise from human vocal formants with zero memory leaks.

- [ ] **Task 3: Implement 2.5-Second Continuous Silence Timer & Call Hangup**
  - **Covers**: RF-3, RF-9, RF-10
  - **Scope**: In `SilenceDetectionService`, initiate an exact 2,500ms countdown upon receiving the first audio frame. If no speech is reported by `VadProcessorService` within 2,500ms, issue a Telnyx Call Control hangup action (`POST /v2/calls/{call_control_id}/actions/hangup`). Ensure each call session maintains an independent timer.
  - **Estimated Time**: 25 min
  - **Done when**: Test call with 2.5 seconds of silence automatically triggers call hangup at exactly 2,500ms ± 50ms.

- [ ] **Task 4: Implement Call Record Updater and Notification Suppressor**
  - **Covers**: RF-4, RF-5, RF-13
  - **Scope**: In `SilenceDetectionService.handleSilenceHangup`, update the `Call` record with `final_status = 'PHANTOM_SILENCE'`. Ensure no Firebase Cloud Messaging (FCM) push notification or WebSocket call alert is dispatched to the user's device. Map `'PHANTOM_SILENCE'` to Spanish label `'Llamada silenciosa / fantasma'` in client presentation views.
  - **Estimated Time**: 20 min
  - **Done when**: Database record reflects `final_status = 'PHANTOM_SILENCE'`, and test asserts zero FCM or WebSocket call notifications are emitted.

- [ ] **Task 5: Implement Early Speech Detection & Audio Buffer Handoff Service**
  - **Covers**: RF-6
  - **Scope**: In `SilenceDetectionService`, when `VadProcessorService` detects human speech before the 2.5s timer expires, immediately cancel the silence timer. Retain the captured speech frames in an audio buffer and forward the stream directly to `RobocallDetectionService` (Spec 006).
  - **Estimated Time**: 25 min
  - **Done when**: Simulated speech at 1.2s halts the silence timer, keeps the call active, and emits an event passing the speech buffer to robocall analysis.

- [ ] **Task 6: Implement Caller Early Disconnect and Frame Drop Handler**
  - **Covers**: RF-7, RF-8
  - **Scope**: In `SilenceDetectionService`, listen for Telnyx `call.hangup` events. If the caller disconnects before the 2.5s timer elapses, cancel the timer, release audio resources, and update the call record with `final_status = 'CALLER_ABANDONED'`.
  - **Estimated Time**: 20 min
  - **Done when**: Caller hanging up at 1.0s aborts VAD cleanly and records `final_status = 'CALLER_ABANDONED'` without triggering phantom silence hangup.

- [ ] **Task 7: Automated Unit and Integration Test Suite for Spec 005**
  - **Covers**: RF-1 through RF-13
  - **Scope**: Implement `apps/api/test/audio/silence-detection.spec.ts`. Test continuous 2.5s silence triggers hangup, speech at 1.5s passes to robocall detection, caller hangup at 1.0s records `'CALLER_ABANDONED'`, and audio memory is released cleanly without disk persistence.
  - **Estimated Time**: 30 min
  - **Done when**: All unit and integration test assertions pass with 100% green coverage for Spec 005.
