# Tasks: Spec 009  EUser Answered Call Takeover

Execution plan for offering a screened call to the user, delivering an Answer/Decline push, bridging the caller to the user on Answer, and concluding every call that is not taken within 20 seconds.

Each task is scoped to 20 E0 minutes of work. RF numbers refer to `docs/specs/009-user-answered-takeover/spec.md`.

---

### Task Dependency Graph

```
Task 1 (Answer Offer Model) ──┬──► Task 2 (Offer Registry) ──━E                              └──► Task 3 (15s Deadline)    ━E                                                             ├──► Task 7 (Answer Action) ──━ETask 4 (Hold Tone at Arrival) ────────────────────────────────┤                              ━E                                                             ├──► Task 8 (Decline Action) ─┤
Task 5 (Screen Verdict ↁEOffer) ─────────────────────────────┤                              ├──► Task 12 (Mobile Answer UX)
Task 6 (FCM Push Payload) ────────────────────────────────────━E                             ━E                                                                                            ━ETask 9 (Caller Hangup During Offer) ───► Task 10 (Outcome Recording) ────────────────────────┤
Task 11 (Auth on Actions) ───────────────────────────────────────────────────────────────────━E```

Tasks 9, 10 and 11 are independent of each other and may be taken in any order after Task 2.
Task 4 may be taken in parallel with Tasks 1 E.

---

- [x] **Task 1: Define the Answer Offer state model in `@moshimoshi/shared`**
  - **Covers**: RF-10, RF-11, RF-15
  - **Scope**: In `packages/shared/src/call/`, add the offer contract: `callControlId`, `userId`, `originNumber` (E.164), `offeredAt`, `deadlineAt`, and a discriminated `AnswerOfferState` of `'offered' | 'answering' | 'answered' | 'declined' | 'expired' | 'withdrawn'`. Add the Spanish action labels `Contestar` and `Rechazar` to the existing label map rather than re-deriving them in the UI. Export the new types from the package index.
  - **Estimated Time**: 25 min
  - **Done when**: `pnpm --filter @moshimoshi/shared typecheck` and `test` pass, and a test asserts the Spanish labels resolve through the single shared lookup so no screen can translate the actions differently.

- [x] **Task 2: Implement the in-memory Answer Offer registry**
  - **Covers**: RF-10, RF-11, RF-13, RF-15
  - **Scope**: Add `AnswerOfferRegistryService` under `apps/api/src/modules/telephony/services/`. Keyed by `callControlId`, it holds at most one live offer per call, transitions state through the Task 1 union, and exposes an atomic `settle(callControlId, outcome)` that returns `'applied' | 'already_final'`. Two concurrent Answer activations must produce exactly one `'applied'`. Concurrent calls for one user must occupy independent keys (RF-13). `onModuleDestroy` clears pending timers.
  - **Estimated Time**: 30 min
  - **Done when**: A test firing `settle('answered')` twice concurrently yields one `'applied'` and one `'already_final'`, two concurrent calls for one user each settle independently, and the registry is empty after destroy.

- [x] **Task 3: Implement the 20-second answer deadline**
  - **Covers**: RF-8, RF-24
  - **Scope**: In the registry or a dedicated `AnswerDeadlineService`, arm a timer when an offer is created and settle it to `'expired'` exactly 20 seconds later. The deadline is measured from offer creation (which is when the push is dispatched), and must be cleared when any other outcome settles first. Follow the existing `OnModuleDestroy` timer-clearing pattern in `apps/api/src/modules/audio/services/silence-detection.service.ts`. The constant is exported so tests and the mobile copy cannot drift.
  - **Estimated Time**: 25 min
  - **Done when**: With fake timers, an unsettled offer is settled to `'expired'` at 19,999 ms and not at 19,998 ms; an offer settled to `'answered'` before the deadline never expires.

- [x] **Task 4: Start the hold tone on arrival and stop it on every exit**
  - **Covers**: RF-1, RF-7, RF-19, RF-28
  - **Scope**: Extend `CallComfortAudioService` (already present from Spec 008 Task 1) so the tone starts in the `call.initiated` branch of `telephony-webhook.controller.ts`, before screening, rather than only after a takeover verdict. Document `RINGBACK_TONE_URL` as a locally held asset so it is not misread as an external dependency (RF-19). Ensure `stopRingback` runs on answer, decline, timeout, caller hangup, and undeliverable push, and that no audio resource outlives a call (RF-7, RF-28).
  - **Estimated Time**: 25 min
  - **Done when**: A test asserts `playRingbackTone` is called for every non-blocked inbound call before any screening verdict, and `stopRingback` is called exactly once on each of the five exit paths.

- [x] **Task 5: Offer the call only after a human verdict**
  - **Covers**: RF-2, RF-3, RF-4
  - **Scope**: Subscribe to the human-classification outcome already produced by `RobocallDetectionService` in `apps/api/src/modules/audio/services/robocall-detection.service.ts` (Spec 006 RF-6) and create an `AnswerOffer` only on that verdict (RF-4). Robocall and phantom-silence outcomes must terminate the call and emit no offer and no push (RF-3). Codec-corruption outcomes, which Spec 006 RF-7 already classifies as human, must be offered. Guard against double-offering when both the screening stage and a redelivered webhook report the same verdict.
  - **Estimated Time**: 30 min
  - **Done when**: A human verdict produces exactly one offer with a 20-second deadline; a `ROBOCALL_BLOCKED` verdict produces none and no notification; a repeated human verdict produces no second offer.

- [x] **Task 6: Build the Answer/Decline push payload with the two actions**
  - **Covers**: RF-2, RF-10, RF-23
  - **Scope**: Extend `BuildTakeoverPushPayload` in `takeover-notification.service.ts` to carry the offer's `deadlineAt` and the two action identifiers, keeping the existing data-only, `ttl: 0` shape. The dispatch must be attempted within 2 seconds of the human verdict (RF-23). One offer produces one Answer and one Decline, never two (RF-10). Keep the payload free of credential material.
  - **Estimated Time**: 25 min
  - **Done when**: The serialized payload contains exactly the expected action keys and no token, and a test asserting the wall clock from verdict to dispatch completes under 2 seconds.

- [x] **Task 7: Implement the Answer action and bridge the caller to the user**
  - **Covers**: RF-5, RF-7, RF-11, RF-14, RF-22
  - **Scope**: Add an authenticated action endpoint that settles the offer to `'answering'`, stops the hold tone (RF-7), and calls the existing `VoiceBridgeService.bridgeCallToUser`  Ewhich has no production caller today. Settle to `'answered'` only after the bridge is reported bridged; on a bridge failure settle to `'withdrawn'` and leave the call to the failure path of Task 12. Do not overwrite screening verdicts already recorded on the call (RF-14).
  - **Estimated Time**: 30 min
  - **Done when**: A test asserts the bridge is invoked once with the caller's leg and the device-reported leg, the tone is stopped before the bridge call, a second Answer is `'already_final'`, and pre-existing verdicts survive.

- [x] **Task 8: Implement the Decline action**
  - **Covers**: RF-6, RF-7
  - **Scope**: Add the Decline action alongside Task 7, settling the offer to `'declined'` and hanging up the call immediately through `TelnyxCallControlService`. Stop the hold tone on this path too (RF-7). Decline must not be distinguishable in timing from Answer for an unauthenticated caller.
  - **Estimated Time**: 20 min
  - **Done when**: A Decline test asserts the hangup action is issued and the offer settles to `'declined'` exactly once, with the tone stopped.

- [x] **Task 9: Handle the caller hanging up during an offer**
  - **Covers**: RF-12
  - **Scope**: In the `call.hangup` branch of `telephony-webhook.controller.ts`, withdraw any live offer for that `callControlId`: stop the hold tone, cancel the 20-second deadline, and record the outcome without waiting for the timeout. The registry must tolerate being settled after the call is already gone.
  - **Estimated Time**: 20 min
  - **Done when**: A hangup during an offer clears the pending deadline (asserted with fake timers that the expiry never fires) and the registry holds no offer for that call afterwards.

- [x] **Task 10: Record each offer outcome in the call history**
  - **Covers**: RF-6, RF-8, RF-9, RF-14
  - **Scope**: Persist the outcome through the existing `ActiveCallService` and the shared Spanish label map. Answered, declined, expired, and unreachable must each read distinctly to the user; `MISSED` already exists in the shared labels and should be reused rather than duplicated. Do not let an offer outcome overwrite an acoustic verdict such as `ROBOCALL_BLOCKED` (RF-14).
  - **Estimated Time**: 25 min
  - **Done when**: `GET /calls` returns a distinct Spanish label for an answered call and for a missed one, and a test asserts an acoustic verdict is never rewritten by a late offer outcome.

- [x] **Task 11: Authenticate every Answer and Decline action**
  - **Covers**: RF-17, RF-27
  - **Scope**: Apply `JwtAuthGuard` to both action endpoints and scope every lookup to the token subject. Never accept a user id from the request. One user must not be able to answer or decline another user's call, and must not be able to act on a `callControlId` they do not own.
  - **Estimated Time**: 25 min
  - **Done when**: An action without a token returns 401, and a test using user A's token against user B's `callControlId` returns 404 and settles nothing.

- [x] **Task 12: Present the connected state honestly on mobile and survive screen-lock**
  - **Covers**: RF-5, RF-18, RF-20, RF-21, RF-22
  - **Scope**: In `webrtc-call-manager.ts` and `ActiveCallScreen.tsx`, do not present the call as active until the user's leg is actually connected (RF-22). On connection failure, play a brief Spanish apology to the caller and terminate (RF-21), degrading to a silent termination when audio never established. Add the foreground service with a persistent ongoing-call notification so an answered call survives screen-lock (RF-20). Retain no audio beyond the call (RF-18). Wire the real push transport behind the existing `call-intent.ts` seam.
  - **Estimated Time**: 30 min
  - **Done when**: A test asserts the screen is not shown as active before connection, a failed connection triggers the apology-then-hangup path, and teardown releases every tracked audio session.

- [x] **Task 13: Conclude calls the user can never be reached for**
  - **Covers**: RF-9, RF-16
  - **Scope**: Detect an undeliverable offer  Eno push token registered, notification permission denied, or device offline  Eand terminate the call immediately rather than holding it for the full 20 seconds. Replace the `LoggingTakeoverPushService` default bound in `telephony.module.ts` with a transport that reports real delivery failure, and keep the logging default only as the no-credentials fallback.
  - **Estimated Time**: 25 min
  - **Done when**: With the push port reporting failure, the call is hung up and recorded missed without waiting for the deadline, and no offer is left pending.

- [x] **Task 14: End-to-end and regression suite for Spec 009**
  - **Covers**: RF-1 through RF-28
  - **Scope**: Add `apps/api/test/telephony/answer-offer.e2e-spec.ts` over the real HTTP stack, substituting only PostgreSQL and the Telnyx Call Control API. Cover the human path, robocall suppression, Answer, Decline, the 20-second expiry, undeliverable push, and caller hangup during an offer. Re-run the existing 530 unit, 120 e2e, 205 mobile and 66 shared tests to confirm the hold-tone change did not regress Spec 005, 006 or 008.
  - **Estimated Time**: 30 min
  - **Done when**: Every RF has a test that fails without the implementation, and the full suite is green with typecheck, lint and build clean in all packages.

---

## Coverage Check

| RF | Task |
|---|---|
| RF-1 | 4 |
| RF-2 | 5, 6 |
| RF-3 | 5 |
| RF-4 | 5 |
| RF-5 | 7, 12 |
| RF-6 | 8, 10 |
| RF-7 | 4, 7, 8 |
| RF-8 | 3, 10 |
| RF-9 | 10, 13 |
| RF-10 | 1, 2, 6 |
| RF-11 | 1, 2, 7 |
| RF-12 | 9 |
| RF-13 | 2 |
| RF-14 | 7, 10 |
| RF-15 | 1, 2 |
| RF-16 | 13 |
| RF-17 | 11 |
| RF-18 | 12 |
| RF-19 | 4 |
| RF-20 | 12 |
| RF-21 | 12 |
| RF-22 | 7, 12 |
| RF-23 | 6 |
| RF-24 | 3 |
| RF-25 | 1 |
| RF-26 | 14 |
| RF-27 | 11 |
| RF-28 | 4 |

Every RF is claimed by at least one task. RF-26 (the offer must not count against the 300 ms
budget) is verified by Task 14 rather than implemented anywhere, because it is a property of *not*
putting offer work in the pre-answer path  Ethe assertion is that the pre-answer stage does not
grow.

## Notes for the Implementer

- **The reusable parts already exist and are tested.** `CallComfortAudioService`,
  `TakeoverNotificationService` and `VoiceBridgeService` are all in place from Spec 008. What is
  missing is wiring: `bridgeCallToUser` has no production caller today, and the push port is bound
  to `LoggingTakeoverPushService`, which only logs.
- **FCM is installed.** `@react-native-firebase/messaging` is now a dependency of
  `@moshimoshi/mobile`; the background handler is registered from `index.ts` and
  the device token is registered through `PATCH /users/me/fcm-token`. What remains
  is external setup (Firebase project, `google-services.json`, the service-account
  env vars) and the native full-screen `TakeoverScreenLauncher`; see the follow-up
  at the end of this file and `docs/fcm-setup.md`.
- **Do not add a conversational assistant.** No TTS screening belongs in this spec; it is
  explicitly out of scope and deferred to its own document.
- **The 20-second deadline is measured from offer creation**, not from push delivery by the carrier, and the assistant restarts it when the reason prompt ends and when the first reason fragment arrives (Spec 018).
  FCM delivery is not observable to the backend, so timing it from dispatch is the only defensible
  reading of RF-24.

---

## Completion notes (backend, Tasks 1–11, 13, 14)

The plan above is the intent; the code that landed differs in three names worth recording:

- **Task 2/3** shipped as `AnswerOfferRegistry` (not `AnswerOfferRegistryService`) with
  `settle()` returning `'settled' | 'already_final' | 'not_found'` (not `'applied'`). The
  `'not_found'` case exists because a caller can settle a call that never had an offer.
- **Task 5** does not subscribe to `RobocallDetectionService` directly. The acoustic stage
  already publishes a human verdict through `ScreeningHandoffPort.beginScreening`; the new
  `AnswerOfferService` *implements* that port, and `AudioModule` aliases it to the token with
  `useExisting`. That is the single join point, and it is asserted in the e2e
  (`app.get(SCREENING_HANDOFF_PORT)` is the `AnswerOfferService` instance). A `ROBOCALL`
  verdict never reaches it — that property is owned by `robocall-detection.service.spec.ts`.
- **Tasks 7/8/11** ship as `CallActionController` with `POST /calls/:callControlId/answer`
  and `/decline`, under `JwtAuthGuard`. A call the token does not own is `404`, deliberately
  indistinguishable from unknown (RF-27); an already-final offer is `409`; a failed bridge
  is `502`.
- **Task 13** implements the *handling* of an undeliverable offer (no realtime socket and the
  push port reports failure ⇒ withdraw, hang up, record `MISSED` with no wait). Replacing
  `LoggingTakeoverPushService` with a real FCM transport is still pending on the package
  install noted above; until then `TAKEOVER_PUSH_PORT` reports failure, which is exactly the
  undeliverable path the tests exercise.
- **Task 3's "Done when"** text ("expired at 19,999 ms and not at 19,998 ms") is treated as an
  off-by-one typo: the test asserts not-expired at 19,999 ms and expired at exactly 20,000 ms
  (RF-24). The deadline is a 20-second window, so 20,000 is the first expired instant.

**Task 12 (mobile) is implemented as policy behind ports.** The native halves are
not built (FCM and a foreground-service module are not installed), so, exactly as
with Task 13's push transport, the task ships the tested policy and an honest
seam:

- `ActiveCallScreen` carries a three-state `status` (`connecting | active |
  failed`) and renders neither the in-call label nor a single control until
  `acceptTakeover` resolves connected (RF-22). The old screen derived "active"
  from the presence of a call object, which the manager now only sets after the
  native session reports `connected`, so the two agree by construction.
- `WebRtcCallManager.acceptTakeover` verifies `session.getState().connectionState
  === 'connected'` and, on any failure, calls a new `TakeoverFailurePort`
  (`apologyAndTerminate(callControlId, audioEstablished)`) before returning
  (RF-21). The device cannot speak to the caller leg — that belongs to the
  backend — so the port is what asks the backend to apologise; a failed handshake
  passes `audioEstablished: false`, which is the spec's silent-termination
  degradation. The real HTTP implementation is deferred with the answer-leg
  wiring (still pending — the mobile app cannot yet place the user's leg).
- A new `ForegroundCallPort` is started on connect and stopped in the single
  `teardown` path (RF-20), alongside returning the audio route and disconnecting
  the session. `teardown` is now the one exit for user hangup, caller hangup and
  network drop, so nothing the call acquired outlives it (RF-18). The Android
  foreground service and its ongoing notification are a config-plugin/module
  concern, deferred with FCM.
- The real push transport behind `call-intent.ts` is now wired on the JS side
  (`firebase-messaging.ts` installs the background handler and `DeviceTokenSync`
  registers the token). Only the native `TakeoverScreenLauncher` remains a seam;
  see the follow-up at the end of this file.

Mobile gates after this change: typecheck and lint clean (4 pre-existing
warnings, none in the touched files), 212 tests green across 23 suites.

**Follow-up (2026-10-10): the mobile realtime path landed.** The foreground half
of RF-1 and the answer-offer UI are now wired on the device:

- `apps/mobile/src/realtime/realtime-client.ts` opens the per-user `/realtime`
  WebSocket with the session's Bearer access token, derives the `ws`/`wss` URL
  from `API_BASE_URL`, reconnects with backoff re-reading the token, and turns an
  `active_call_takeover` frame into the same `ActiveCallTakeoverPayload` the FCM
  seam produces (it reuses `isActiveCallTakeoverPayload`/`toTakeoverPayload`).
  The transport sits behind a `RealtimeSocketFactory` port, so parsing and
  reconnection are tested without a network.
- `AppNavigator` restores a stored session on boot via `loadSession` (there was
  no boot-time restore before), opens the channel for the session's lifetime, and
  navigates to `TakeoverOfferScreen` when an offer arrives. The screen renders the
  two RF-10 actions from `ANSWER_ACTION_LABELS` (RF-25) and owns no policy; the
  20-second deadline stays server-side (RF-8, RF-24).
- Decline is wired end to end: `AppNavigator` calls the new `declineCall`
  client (`POST /calls/:callControlId/decline`). Answer is delegated to an
  `onAnswerOffer` prop, which is a no-op until the answer-leg channel exists
  (RF-5 remains server-complete, device-incomplete).
- `REALTIME_PATH` moved into `@moshimoshi/shared`; the API re-exports it from
  `realtime.constants.ts`, so client and server share one literal (AGENTS §2.7).

Mobile gates after this change: typecheck and lint clean (4 pre-existing
warnings), **236 tests green across 25 suites**.

Gate results after this change: `@moshimoshi/shared` typecheck/lint and 70 tests green;
`@moshimoshi/api` typecheck/lint/build, 648 unit tests (46 suites) and 134 e2e tests
(9 suites) green.

**Follow-up (2026-10-10): the real FCM transport landed (Tasks 6, 12, 13).** The
`LoggingTakeoverPushService` fallback is no longer the only binding; a real
transport now exists and the device can register for it:

- **Backend transport.** `apps/api/src/modules/telephony/services/
  fcm-takeover-push.service.ts` implements `TakeoverPushPort` over
  `firebase-admin` (`FirebaseAdminMessagingClient`, behind the `FcmMessagingClient`
  port). It addresses the recipient by `userId`, reads `User.fcm_token`, and sends
  a data-only message (`android.priority: high`, `ttl: 0`); a user with no token
  is *undeliverable* (returns `false`), and a token FCM reports as unregistered is
  cleared with a write scoped to the exact value. `telephony.module.ts` binds
  `TAKEOVER_PUSH` with a factory: `FcmTakeoverPushService` when
  `FIREBASE_PROJECT_ID`/`FIREBASE_CLIENT_EMAIL`/`FIREBASE_PRIVATE_KEY` are all
  present, otherwise the logging fallback — so the e2e suites (no FIREBASE env)
  still exercise the undeliverable path unchanged.
- **Device registration.** `User.fcm_token` (migration
  `20261010090000_add_fcm_token_to_user`) is written through `PATCH
  /users/me/fcm-token` and cleared through `DELETE /users/me/fcm-token`
  (`UserController`, `JwtAuthGuard`), enforcing one device per user. On mobile,
  `DeviceTokenSync` registers on sign-in and clears on sign-out behind the
  `FcmMessagingPort`, and `AppNavigator` drives it for the session's lifetime.
- **Background handler.** `apps/mobile/src/services/notifications/
  firebase-messaging.ts` imports `@react-native-firebase/messaging` (v26 modular
  API) in one place and registers `createTakeoverIntentHandler` via
  `setBackgroundMessageHandler` from `index.ts`. Presenting the full-screen
  intent is still the native `TakeoverScreenLauncher` seam; the shipped launcher
  logs. Setup steps are in `docs/fcm-setup.md`.
- **Gates after this change.** api: typecheck/lint/build clean, 662 unit tests
  (48 suites), 140 e2e tests (10 suites). mobile: typecheck/lint clean, 255 tests
  (28 suites). shared: 70 tests.
- **Still unverified.** The end-to-end wake (`Done when`: a locked device waking
  to the takeover dialog) needs a real Firebase project, `google-services.json`,
  a prebuild, and a physical device; recorded in `docs/todo.md`.
