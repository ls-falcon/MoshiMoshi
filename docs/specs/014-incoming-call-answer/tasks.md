# Tasks: Spec 014 — Incoming Screened Call Answer

Execution plan for delivering the device end-to-end of a screened call: a locked or backgrounded phone wakes to the system incoming-call screen, the user answers, the device places its audio leg, the backend bridges the caller to it, and the app shows the live in-call screen with two-way audio.

RF numbers refer to `docs/specs/014-incoming-call-answer/spec.md`. The mechanism is refined by Spec 014 but the offer lifecycle (Spec 009) and the in-call controls (Spec 008) remain the authority for what they define.

---

## Prerequisites (external — not code)

These are outside this repository and must exist before Task 6 can verify anything. Each is already recorded in `docs/todo.md` under "Blocked".

- A **Firebase project** with `apps/mobile/google-services.json` and the three `FIREBASE_*` backend env vars (`docs/fcm-setup.md`).
- A **physical Android phone** with the development client built onto it (`pnpm --filter @moshimoshi/mobile native:prebuild`, then an EAS/local dev-client build). `@telnyx/react-native-voice-sdk`, `react-native-webrtc` and `@react-native-firebase/messaging` are native and cannot run in Expo Go.
- **Telnyx credentials** on the backend (`TELNYX_API_KEY`, `TELNYX_CONNECTION_ID`, an application wired to the virtual number) so the bridge call reaches the carrier, and the backend reachable at a public URL so Telnyx can deliver webhooks.
- `pnpm install` — already satisfied; the workspace `node_modules` (root and `apps/mobile`) is installed.

---

### Task Dependency Graph

```
Task 1 (native Telecom module) ──┐
Task 3 (Telnyx leg adapter)    ──┼──► Task 4 (orchestrator + wiring) ──► Task 5 (unit tests) ──► Task 7 (docs + gates)
Task 2 (JS port + launcher)    ──┘                                              │
                                                                                └──► Task 6 (on-device verification)
```

Tasks 1, 2 and 3 are independent and may be built in any order. Task 4 needs all three. Task 6 needs a physical device and the live services above.

---

### Task 1: Native self-managed system incoming-call module and config plugin
- **Covers**: RF-1, RF-2, RF-3, RF-11
- **Scope**: Add a Kotlin Expo Module under `apps/mobile/modules/` that registers an Android **self-managed `ConnectionService`** with a `PhoneAccount` (`CAPABILITY_SELF_MANAGED`) and drives the system incoming-call UI with `TelecomManager.addNewIncomingCall`. The module exposes: a capability check (can a self-managed call be placed — permission granted, `PhoneAccount` registered), `presentIncomingCall(payload)`, `dismissIncomingCall()`, `endCall()`, and events for the system callbacks the user triggers (`answered`, `declined`, and the call ending). Wire `android.permission.MANAGE_OWN_CALLS`, the service declaration, and the `PhoneAccount` registration through an **Expo config plugin** in `app.json` — never hand-edit `android/` (AGENTS.md §11.11). The module is autolinked like any Expo Module.
- **Estimated Time**: 3–4 h (the largest and least-certain task)
- **Done when**: On a device, a call placed to `presentIncomingCall` rings as a **system** incoming call and is answerable from the lock screen; the JS side receives `answered`/`declined`; a second `addNewIncomingCall` for the same call is refused.
- **Implementation note - why Telecom and not a full-screen intent**: on Android 10+ a background activity launch is restricted and a full-screen intent degrades on Android 14+, so a self-managed `ConnectionService` is the only path that reliably rings and is answerable from the lock screen (spec RF-2, RF-3; aligns with Spec 008's "without unlocking first").
- **Implementation note - capability drives RF-11**: the capability check is what lets Task 4 choose the in-app overlay instead. If the `PhoneAccount` cannot be registered or `MANAGE_OWN_CALLS` is unavailable, the module reports "not presentable" rather than throwing.
- **Implementation note - manifest vs config plugin (deviation from the wording above)**: the permission and `<service>` declaration live in the module's own `android/src/main/AndroidManifest.xml`, not a config plugin. Gradle merges a library module's manifest into the app manifest, so this is the idiomatic Expo Module placement and it still never hand-edits the generated `android/` (AGENTS.md §11.11). A config plugin would duplicate the same entries. The capability check also gates on `Build.VERSION.SDK_INT >= O`, since self-managed calling is Android 8+.
- **Implementation status**: written. The module config, Gradle, manifest and Kotlin are in `apps/mobile/modules/telecom-call/`, and `expo-modules-autolinking search --platform android` discovers it (`expo.modules.telecomcall.TelecomCallModule`). It **cannot be compiled on this machine** (no Android SDK/Gradle) — the compile and the device behaviour are only provable in Task 6.
- **Verified**: pending (native compile + device).

### Task 2: JavaScript port over the native module, and replace the logging launcher
- **Covers**: RF-1, RF-2, RF-11
- **Scope**: Add a `TelecomCallPort` (in `apps/mobile/src/modules/telecom/`) that mirrors the native module — `canPresentSystemCall()`, `presentIncomingCall(payload)`, `dismissIncomingCall()`, `endCall()`, and an event subscription for `answered`/`declined` — with a real implementation over the Expo Module and a no-native implementation used by Jest and Expo Go. Replace `createLoggingTakeoverLauncher()` with a launcher that validates the payload (reusing `isActiveCallTakeoverPayload`/`toTakeoverPayload`) and calls `presentIncomingCall`, and swap it in at `apps/mobile/index.ts:12`.
- **Estimated Time**: 1 h
- **Done when**: The background FCM handler presents the system call screen through the port (verified manually in Task 6); with no native module the port reports "not presentable" and the launcher falls back, without throwing.
- **Implementation note - keep the seam**: `call-intent.ts` already proves the payload contract without the native module; this task only adds the transport behind it, so the existing handler tests keep passing unchanged. The launcher trusts its typed input because `createTakeoverIntentHandler` already validated and projected the raw FCM data via `isActiveCallTakeoverPayload`/`toTakeoverPayload` before calling it.
- **Implementation status**: done. `telecom-call-port.ts` provides the native port, the no-native no-op port, the resolver, and `createSystemTakeoverLauncher`; `index.ts` now registers the system launcher with the logging launcher as fallback. The no-native fallback is covered by 12 unit tests (`telecom-call-port.spec.ts`); `pnpm --filter @moshimoshi/mobile test` is green (32 suites, 319 tests). The on-device presentation is Task 6.
- **Verified**: unit behaviour verified; on-device presentation pending (Task 6).

### Task 3: Real `VoiceSessionPort` over `TelnyxSession` that answers the backend-dialled device leg
- **Covers**: RF-4, RF-15, RF-17
- **Scope**: Implement a concrete `VoiceSessionPort` (in `apps/mobile/src/services/telephony/`) backed by the existing `TelnyxSession` and the Telnyx RN SDK. `connect()` fetches the ephemeral credential (Spec 003, `requestEphemeralToken`) using the session access token, registers, then **answers the inbound invite the backend places for the device**, and exposes its `call_control_id` internally. `setLocalAudioEnabled`, `getState`, `onRemoteEnded`, `onNetworkDropped` map onto the SDK's track and notification events.
- **Estimated Time**: 2–3 h
- **Done when**: With a real credential, `acceptTakeover` adopts the backend-dialled leg, `getState().connectionState === 'connected'`, and disconnecting releases the leg.
- **Implementation note - backend-dialled device leg (design pivot, replaces the self-dial)**: the device never calls `TelnyxRTC.newCall`. The backend recovers the user's WebRTC identity from its token audit trail, dials `sip:<gencred>@sip.telnyx.com` through the Call Control application, and the SDK delivers it as a genuine inbound invite — the Telnyx webrtc demo's receiving model. Devices do not report leg ids or credentials to the Answer endpoint: `POST /calls/:id/answer` is consent only. This replaces the earlier self-dial/loopback design, whose looped-back far leg kept colliding with the outbound leg's own call object.
- **Implementation note - never the master key**: only the Spec 003 ephemeral token crosses to the device; the credential is cached in memory like the rest of `TelnyxSession` and never persisted (RF-17, Spec 003 RF-9).
- **Implementation status**: rewritten for the backend-dialled device leg. `telnyx-voice-session.ts` registers, waits for the backend's invite (polled from `activeCalls` and auto-answered from the notification path, both sharing one answered-once guard), waits for the ANSWER-assigned `telnyx_call_control_id`, and reports connected. `placeCall`, the loopback answer/mirror repair and the connect-time mute are gone. Covered by `telnyx-voice-session.spec.ts` (17 tests) against a fake `TelnyxRtcClient`; `pnpm --filter @moshimoshi/mobile test` is green (373 tests). The on-device live path remains Task 6.
- **Verified**: unit behaviour verified against a fake SDK; the real backend dial + invite delivery pending (Task 6).

### Task 4: Device takeover orchestrator — presentation, answer, bridge, failure, dedupe
- **Covers**: RF-1 through RF-15
- **Scope**: Add a device coordinator (e.g. `apps/mobile/src/services/telephony/takeover-coordinator.ts`) that owns the offer-to-conversation flow and is the single place the two transports converge:
  - On an offer (realtime frame in `AppNavigator.onTakeover`, or the FCM background handler), present the **system call screen** via `TelecomCallPort`; if the port reports "not presentable", fall back to the existing `TakeoverOfferScreen` overlay (RF-1, RF-2, RF-11).
  - On **answer**: build the `WebRtcCallManager` with the Task 3 adapter, and call `acceptTakeover` (RF-4, RF-6). The manager kicks the SDK registration first, then POSTs `answerCall(accessToken, callControlId)` — consent only, no body — and awaits the session, which adopts the backend-dialled invite. On success present `ActiveCallScreen`.
  - On **decline**: `declineCall` and dismiss the system screen (RF-7).
  - On **connect/failure**: if the leg cannot be established, inform the user (Spanish) and release the caller promptly by calling `declineCall`, so the caller takes the unanswered path without waiting out the timeout (RF-10).
  - **Dedupe** one surface per call across both transports, **once** for a repeated answer, and **no surface** when no session is present (RF-12, RF-13, RF-14).
  - **Dismiss** the system screen on timeout or caller hangup (RF-8, RF-9) — the backend already settles those cases (Spec 009).
- **Estimated Time**: 3 h
- **Done when**: The two transports each reach the same coordinator; the system screen is shown when available and the overlay when not; answering connects and bridges exactly once; a failed connect informs the user and releases the caller; a duplicate offer produces one surface.
- **Implementation note - do not double-present**: today the realtime path sets `offer` state and the FCM path logs; both must route through the coordinator instead, or a foreground call could produce both a system screen and an overlay (RF-12).
- **Implementation note - signed-out guard**: the coordinator is only armed while a session exists (`AppNavigator` already gates the realtime channel and `DeviceTokenSync` on `accessToken`); with no session it presents nothing (RF-14).
- **Implementation status**: done (code). `takeover-coordinator.ts` owns presentation/answer/decline/settle/dedupe; `AppNavigator` builds it per session, feeds it the realtime frame, and mounts `ActiveCallScreen` on answer; `create-call-manager.ts` assembles the manager over `TelnyxVoiceSession`, a no-op audio route, `declineCall` (failure, RF-10), `NOOP_FOREGROUND_CALL` (RF-20 deferred) and `answerCall` (RF-4). `WebRtcCallManager` gained `beginOffer()` so the in-call screen can read the offered call before connect (the manager's `call` returns the offer until the media path is live, then the active call). `createCallManager` is injected from `App.tsx` so `AppNavigator` never imports the native SDK. `pnpm --filter @moshimoshi/mobile test` is green (34 suites, 353 tests); typecheck and lint exit 0.
- **Implementation note - legacy `onAnswerOffer` seam kept**: when injected it takes precedence over `createCallManager`, preserving the existing tests unchanged while the default path opens the real in-call screen.
- **Known gap - cold-start answer handoff**: the FCM background handler presents the system screen directly (via the Task 2 launcher), so if the app process is not alive when the user answers, the coordinator was never told the offer and there is no conversation handoff. The foreground path (realtime frame or foregrounded push) is covered because the coordinator is attached. Closing the cold-start gap needs a design decision (a queryable pending call on the native module, or relaunch-with-`callControlId`), so it is left open rather than invented (AGENTS.md §13) and tracked in Task 6 / `docs/todo.md`.
- **Verified**: unit behaviour verified (coordinator, port, adapter, manager, navigator wiring); on-device presentation and the cold-start handoff pending (Task 6).

### Task 5: Unit tests for the device orchestration
- **Covers**: RF-1 through RF-14
- **Scope**: With the native module and the SDK behind ports (no device needed), add suites asserting:
  - `takeover-coordinator.spec.ts`: system-screen chosen when presentable, overlay chosen when not; one surface for an offer delivered over both transports; a repeated answer connects once; no surface when signed out; failure informs the user and releases the caller.
  - The Task 3 adapter against a fake `TelnyxRtcClient`: `connect` fetches a credential, places a leg, reports `connected` and the leg id; `disconnect` releases.
  - The Task 2 port with no native module: reports "not presentable" and the launcher falls back without throwing.
- **Estimated Time**: 1.5 h
- **Done when**: Every RF except the on-device audio (RF-15's real budget) has a test that fails without its implementation; `pnpm --filter @moshimoshi/mobile test` is green.
- **Implementation note - measure RF-15 as policy**: the < 2.0 s connect budget is asserted against the port (as Spec 008 Task 5 does); real media timing on the handset is Task 6.
- **Implementation status**: done. `takeover-coordinator.spec.ts` (15 tests: presentable vs overlay, one surface for both transports, repeated answer connects once, signed-out no-op, failure/decline/settle, detach), `telecom-call-port.spec.ts` (12: no-native fallback), `telnyx-voice-session.spec.ts` (10: connect/leg/report against a fake SDK), `webrtc-call-manager.spec.ts` (offered-call exposure and clearing) and `AppNavigator.spec.tsx` (in-call screen opens on answer). `pnpm --filter @moshimoshi/mobile test` is green (34 suites, 353 tests).
- **Verified**: unit behaviour verified; the real connect budget on the handset is Task 6.

### Task 6: On-device verification (manual)
- **Covers**: RF-1 through RF-5, RF-15
- **Scope**: With the prerequisites in place, on the physical phone: lock the device, place a call to the user's Telnyx virtual number from an external phone, confirm the **system incoming-call screen** rings and is answerable without unlocking (RF-1, RF-2, RF-3); answer and confirm two-way audio and the app's in-call screen with the caller number and a running duration (RF-4, RF-5); confirm connect completes within 2.0 s (RF-15); decline, let it time out, and hang up as the caller to confirm the screen dismisses each way (RF-7, RF-8, RF-9); force the app to a state where the system screen cannot show and confirm the overlay appears (RF-11).
- **Estimated Time**: 1–2 h
- **Done when**: Every Completion Criterion in `spec.md` is demonstrated on the device and recorded (with the build commit) in `docs/todo.md`.
- **Implementation note - this is the only place the native behavior is proven**: Tasks 1–5 assert policy against fakes; the audio, the lock screen, and the bridge are only real here (see `docs/todo.md` "Telnyx live integration" and "Android device").
- **Verified**: pending.

### Task 7: Document the deferrals, annotate the superseded specs, and run gates
- **Covers**: RF-1 through RF-18 (process)
- **Scope**:
  - Annotate `docs/specs/008-active-call-controls/spec.md` (RF-1 mechanism) and `docs/specs/009-user-answered-takeover/spec.md` (RF-20) to point at Spec 014, in the same way Spec 012's out-of-scope line was annotated for Spec 013.
  - Update `docs/todo.md`: mark the FCM wake and the mobile answer-seam items as resolved (or narrowed), and add the two deferrals — **native speaker routing** (Spec 008 RF-9/RF-10) and **call-survives-screen-lock foreground service** (Spec 009 RF-20) — as the current iterations' explicitly deferred work.
  - Update `AGENTS.md` only if a rule it states now disagrees with Spec 014 (AGENTS.md §13).
  - Run `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test`.
- **Estimated Time**: 45 min
- **Done when**: The docs name Spec 014 as the owner of the device answer path and list the deferrals, and all three gates exit 0.
- **Verified**: pending.

---

### Task 8: Ring and vibrate the offer, in every path
- **Covers**: RF-19
- **Scope**:
  - Add `CallRinger` to the native module: a looping ringtone plus a repeating vibration, both driven by the device's ringer mode, the "vibrate when ringing" setting and the interruption filter. A 30 s cap so a leaked start cannot ring forever.
  - Start it from `TelecomCallPresenter` before the foreground branch, so the in-app overlay rings too (it posts no notification). Stop it on answer, on reject, on teardown and on `dismissIncomingCall`, which the coordinator already calls on every exit.
  - Bump the notification channel to `incoming_screened_calls_v2`, delete the legacy channel and make the new one silent: the sound is a one-shot that Android freezes at creation, which is why later calls were silent.
  - Declare `android.permission.VIBRATE` in `app.json`.
  - Post the standing offer as a notification when the user leaves the app mid-ring,
    so a foreground offer stays answerable; cancel it with the offer, and let the
    notification's Decline settle the offer through `TelecomCallBus` when there is
    no native connection.
- **Estimated Time**: 1 h
- **Done when**: a call rings and vibrates with the app in the foreground, backgrounded and locked; the ring stops on answer, decline and deadline; silent mode vibrates only; DND is respected.
- **Verified**: pending a device build (`expo prebuild` + dev client).

---

## Coverage Check

| RF | Task |
|---|---|
| RF-1 | 1, 2, 4 |
| RF-2 | 1, 2, 4 |
| RF-3 | 1 |
| RF-4 | 3, 4, 6 |
| RF-5 | 4, 6 |
| RF-6 | 4 |
| RF-7 | 4, 6 |
| RF-8 | 4, 6 |
| RF-9 | 4, 6 |
| RF-10 | 4 |
| RF-11 | 1, 2, 4, 6 |
| RF-12 | 4, 5 |
| RF-13 | 4, 5 |
| RF-14 | 4, 5 |
| RF-15 | 3, 5, 6 |
| RF-16 | 4, 5 |
| RF-17 | 3 |
| RF-18 | 4 (existing `JwtAuthGuard`, Spec 009 RF-27) |
| RF-19 | 8 |

Every RF is claimed by at least one task. RF-18 is satisfied by the existing authenticated endpoints; the plan only asserts the device cannot act on another account's call.

---

## Open risks carried into implementation

- ~~**The outbound-leg target is unresolved** (Task 3).~~ **Resolved by the backend-dialled device leg**: the backend places the leg itself through the Call Control application (`POST /v2/calls` with `TELNYX_CALL_CONTROL_APP_ID`), so no device-side dial destination exists any more. The remaining on-device risk is narrowed to invite delivery and audio (Task 6).
- **Telecom availability varies by OEM/Android version.** Task 1's capability check plus Task 4's overlay fallback (RF-11) are the mitigation, but real-device behavior needs Task 6 to confirm.
- **WebRTC registration must be up before the backend dials.** `beginOffer` pre-warms the SDK registration while the offer is on screen to close that race; a slow registration that loses the invite surfaces as `device_unanswered` on the backend and a failed connect on the device. Verify in Task 6.
- **The deferral of Spec 009 RF-20 is a real regression** (recorded in `spec.md` Open Questions): an answered call is not guaranteed to survive the screen locking this iteration. Task 7 records it in `docs/todo.md`.
