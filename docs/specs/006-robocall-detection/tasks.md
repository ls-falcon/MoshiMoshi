# Tasks: Spec 006 — Pre-Recorded Audio Detection and Hangup

Execution plan for detecting DTMF tones, analyzing acoustic spectral patterns for pre-recorded speech with an 0.80 confidence threshold, enforcing the 3.0-second speech analysis cap, and terminating robocalls silently.

---

### Task Dependency Graph

```
Task 1 (DTMF & Tone Detector) ────────────────────────────────────────────────────────┐
Task 2 (Acoustic Feature Extractor) ──► Task 3 (Robocall Classifier) ──► Task 4 (3.0s Cap & Human Fallback) ──► Task 5 (Robocall Hangup & Suppressor) ──► Task 7 (E2E Tests)
                                                                       └──► Task 6 (Disconnect & Buffer Cleanup) ──────────────────────────────────┘
```

---

- [ ] **Task 1: Implement Real-Time DTMF and Carrier Tone Detector Service**
  - **Covers**: RF-1, RF-2
  - **Scope**: In `apps/api/src/modules/audio/services/tone-detector.service.ts`, implement Goertzel algorithm or FFT frequency bin inspection to detect DTMF dial tones (e.g. 697–1633 Hz) and fax/carrier tones (1100 Hz, 2100 Hz). If continuous tone energy is detected for >300ms, immediately issue a Telnyx Call Control hangup action.
  - **Estimated Time**: 25 min
  - **Done when**: Simulated audio containing DTMF tones or dial tone triggers immediate call termination within 400ms.

- [ ] **Task 2: Implement Acoustic Spectral Feature Extractor**
  - **Covers**: RF-1, RF-12, RF-13
  - **Scope**: In `apps/api/src/modules/audio/services/acoustic-feature-extractor.service.ts`, compute short-time Fourier transforms (STFT) over incoming speech frames. Extract spectral flux, pitch variance, harmonicity, and repetitive audio cadence. Ensure frames are held strictly in memory and released when the call ends.
  - **Estimated Time**: 30 min
  - **Done when**: Unit test processes audio chunks and extracts feature vectors (pitch variation, spectral uniformity) within 5ms per frame.

- [ ] **Task 3: Implement Robocall / Pre-Recorded Audio Classifier Service**
  - **Covers**: RF-3, RF-8, RF-10
  - **Scope**: Create `RobocallClassifierService` in `apps/api/src/modules/audio/services/robocall-classifier.service.ts`. Evaluate extracted acoustic features against pre-recorded speech models. Output a normalized confidence score between `0.0` and `1.0`. Evaluate independently per call session.
  - **Estimated Time**: 25 min
  - **Done when**: Pre-recorded studio marketing audio scores >= 0.80; natural human conversation scores < 0.60.

- [ ] **Task 4: Implement 3.0-Second Speech Analysis Duration Cap & Human Fallback**
  - **Covers**: RF-6, RF-7, RF-11
  - **Scope**: In `RobocallDetectionService`, maintain a timer accumulating duration of detected speech frames up to a maximum cap of 3.0 seconds (3,000ms). If speech duration reaches 3.0 seconds and confidence remains below 0.80, or if audio frames are corrupted, classify caller as human and advance to Spec 008 screening takeover.
  - **Estimated Time**: 25 min
  - **Done when**: Audio with confidence < 0.80 transitions to screening takeover after accumulating 3.0s of speech; corrupted audio safely defaults to human screening.

- [ ] **Task 5: Implement Robocall Termination Executor and Notification Suppressor**
  - **Covers**: RF-4, RF-5, RF-14
  - **Scope**: In `RobocallDetectionService.terminateRobocall`, issue Telnyx hangup command. Update the `Call` record with `final_status = 'ROBOCALL_BLOCKED'` and save the confidence score. Suppress all push, vibration, and audible notifications to the mobile device. Map status to Spanish label `'Llamada automática / Grabación bloqueada'` in UI views.
  - **Estimated Time**: 20 min
  - **Done when**: Test call with >=0.80 confidence is hung up; database record reflects `'ROBOCALL_BLOCKED'`; zero notifications sent to client.

- [ ] **Task 6: Implement Caller Disconnect and Acoustic Buffer Cleanup Handler**
  - **Covers**: RF-9, RF-13
  - **Scope**: In `RobocallDetectionService`, subscribe to `call.hangup` events. If the caller disconnects while spectral analysis is running, abort in-flight computation cleanly, destroy audio buffers, and record `final_status = 'CALLER_ABANDONED'` without throwing unhandled exceptions.
  - **Estimated Time**: 20 min
  - **Done when**: Abrupt caller hangup during FFT analysis halts processing cleanly and updates status to `'CALLER_ABANDONED'` with no memory leaks.

- [ ] **Task 7: Automated Unit and Integration Test Suite for Spec 006**
  - **Covers**: RF-1 through RF-14
  - **Scope**: Implement `apps/api/test/audio/robocall-detection.spec.ts`. Test DTMF tone hangup, pre-recorded audio matching >=0.80 triggering hangup, human speech completing 3.0s advancing to screening, caller early hangup, and memory cleanup.
  - **Estimated Time**: 30 min
  - **Done when**: 100% of test assertions pass green for all Spec 006 criteria.
