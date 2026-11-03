# TODO  EKnown Problems, Gaps, and Pending Work

Living list of everything that is **not** done, **not verified**, or knowingly
imperfect. Newest entries first within each section.

Update this file in the same change that introduces or resolves an item.

---

## Verified since this file was created

- **Offer window, mailbox handoff and recording download corrected (2026-11-02).** The decision window is now
  20 seconds and is restarted when the assistant's reason prompt ends and when the first reason fragment
  arrives; the new deadline is pushed to the device so its local dismissal timer re-arms (Specs 009 RF-8/RF-24,
  018). The mailbox now stops the assistant transcription before starting its own (fixing the HTTP 422 seen on
  a live call), seeds the voicemail transcript with what the caller told the assistant, and dedupes a buffered
  final fragment. `call.recording.saved` arriving after `call.hangup` now backfills the voicemail row instead of
  being dropped, which is what left `recording_url` null and made the device show “download pending” then fail;
  the parser prefers `public_recording_urls` over a private `s3://`/`gs://` value, and the device no longer
  sends the API bearer token to the provider URL. Assistant prompt echoes are now filtered from the screening
  transcript: a fragment that is wholly a piece of the prompt just spoken (for example “Gracias” from the
  reason prompt) is dropped, while “Gracias, llamo por…” is kept. The Telnyx deepfake request, event names
  and fields were re-checked against the vendor docs and match. Gates green (shared 133, API 679, e2e 143,
  mobile 506).
  **Still unverified:** a real `real`/`fake` verdict, the extended window on a physical device, and the
  voicemail already stored without a URL (it cannot be backfilled and has to be deleted).

- **Deepfake silence handling and window corrected (2026-11-02).** A live screened call was ended with
  `PHANTOM_SILENCE` while the caller had already been transcribed, because a vendor `silence_timeout` was
  applied unconditionally. `silence_timeout` is now recorded as the screening verdict and becomes phantom
  silence only when neither the live assistant session nor the persisted transcript has speech; a failed
  transcript read deliberately does not hang up. The detection window was raised from 15/30 to **45/60**
  seconds (Specs 005 RF-11, 006 RF-2) so the verdict outlives the assistant prompt and the caller's
  response. Gates green (API 671, e2e 143). **Still unverified:** a real `real`/`fake` verdict and the new
  window against Telnyx; only `silence_timeout` has been observed live.

- **Decision (2026-11-01): filtering is cloud-only.** Whitelist and blacklist are enforced by the backend
  over the keyed HMAC `ListMembership`, at signalling. The device stores the raw lists only for editing and
  for deriving the keyed delta; it does **not** evaluate calls, and the native `CallScreeningService` is
  permanently out of scope. The unused local decision engine and its tests were removed. `DISABLE_PERSONAL_LISTS`
  remains a **local development bypass** to isolate features; it must not be set in a deployed environment,
  because it disables both lists. Offline list edits and exception windows take effect at the carrier once
  the sync/mirror succeeds. `AGENTS.md` §1/§2/§3/§6/§7/§8/§9/§11 and Specs 007/015/020 were updated to match.

- **Full spec audit and remediation (2026-11-01).** All 23 specs were audited against the code and tests, and the
  material gaps were fixed: registration now persists its refresh token and Spec 001 no longer requires SMS;
  reporting is call-scoped, Delivery lowers risk, and an over-long comment is truncated; caller identity uses a
  real Telnyx Number Lookup and reaches the device and the call detail; the screening lifecycle records
  `CALLER_ABANDONED`/`USER_ANSWERED`/`CALLER_HANGUP`, runs the 5 s answer window before the 10 s phantom, falls
  through when STT fails, withdraws offers over the realtime channel, and releases the caller when the device
  media path fails; the direct-ring timeout no longer leaves the phone ringing; voicemail shows its received time
  and autoplays from a notification. Gates green (shared 132, API 662+, e2e 142, mobile 522+). **Deferred and
  recorded:** the audio route switch, the foreground service, and Spec 022 RF-16's custom assistant response
  (the 019 push-at-download wording was amended to push at transcript time). **Still unverified:** every live
  Telnyx behaviour, device audio and lock-screen paths, and the new Number Lookup field mapping against a real
  key.

- **Specs 023 (reporting) plus the Spec 004 / 007 history amendments implemented (2026-10-31).** A call can
  now be rated from its detail with the four closed categories, one report per account per 90 days
  (resubmission replaces it), and a floor of three distinct reporters before a number's category moves;
  ties go to the more dangerous label, and concealed callers, the user's own numbers and whitelisted
  numbers are refused. The history gained the five filter chips and a two-character search over the number
  or the screening transcript (case- and accent-insensitive), each row opens a detail with both transcripts,
  and a prefix-blocked row states `Bloqueado por prefijo <range>`. Gates green (shared 131, API 638, e2e
  141, mobile 517). **Still unverified:** the report write path against a populated `PhoneNumber` table, the
  read side of a category change reaching the device's reputation cache, and the detail layout on a real
  screen.

- **Specs 021 and 022 implemented (2026-10-30).** Quick replies and free text are spoken through the
  assistant (interruption and speech in one `speak` with `stop: 'all'`; a terminal reply ends in the
  mailbox), and the availability profile is reduced to three values with STRICT handing unknown callers to
  the mailbox without the assistant. The profile is stored locally before it is mirrored, with a foreground
  retry. Gates green (shared 121, API 619, e2e 141, mobile 488). **Still unverified:** the live behaviour
  of `speak.stop`, the BUSY/BUSY-mismatch flow on a device, and the Spanish mailbox greeting.

- **Spec 020 temporary call exception implemented (2026-10-27).** A 15/30/60-minute window with two modes: `DIRECT_RING` answers and rings the device without the assistant, `BASIC_SCREENING` runs the assistant and never blocks. The device writes `LOCAL_FILTER_EXCEPTION` first and mirrors to `POST /filtering/exception`; while active, blocked prefixes are bypassed, the blacklist still rejects and the whitelist keeps its precedence. Expiry is decided by the timestamp on both sides, a 60-second job restores the backend copy, and both expiry and cancel notify the user. Gates green (shared 111, API 761, e2e 154, mobile 463). **Corrected 2026-11-01:** the offer path *does* read the window and changes how a `DIRECT_RING` call is presented (`takeover-coordinator.ts` flags the offer). Filtering is backend-only by decision: the device does not evaluate calls, and the local window only shapes the presentation until the cloud mirror succeeds. The restore job is still unverified against a live account.

- **Spec 019 smart voicemail implemented (2026-10-27).** The screening surface gained "Enviar a buzón" (`POST /calls/:callControlId/voicemail`) and an expired offer now goes to the mailbox instead of hanging up. The carrier records and transcribes; the transcript, duration and provider recording reference are stored on `Voicemail` at hangup. The device downloads the audio into its own filesystem, then calls `POST /voicemails/:id/downloaded`, which clears the stored URL and deletes the carrier copy. Inbox and player are reachable from the configuration list; playback reads the local file only; deleting a message removes the audio and the transcript. A failed download keeps the cloud copy and leaves a retry state. Gates green (shared 104, API 748, e2e 142, mobile 436); live recording, download and delete still unverified on a real call.

- **Spec 018 assistant screening implemented (2026-10-26).** Telnyx Call Control `speak` (Ultra voice `Telnyx.Ultra.ae823354-f9be-4aef-8543-f569644136b4`) and `transcription_start`/`call.transcription` drive an assistant-first flow: name question, advisory name match, always-notify, then reason question with live transcript on the decision screen. 5 s silence window, 10 s phantom-silence drop. Gated by `ASSISTANT_SCREENING_ENABLED`. Gates green; live Telnyx TTS/STT and on-device transcript still unverified.

- **Spec 015 Tasks 4?5 complete (resolved 2026-10-23).** Backend signaling filter wired (allow-first before prefix/reputation/assistant; BLOCK �� reject + BLOCKED_BLACKLIST; ALLOW �� answer+ringback skip screening). Device local-list-filter.ts added. expo-contacts import in BlacklistWhitelistScreen (permission, filter absent from both lists, normalized E.164, multi-select �� whitelist; no network). Gates green; apply ListMembership migration. (resolved 2026-10-23).** Personal-list signaling filter added in backend (PersonalListSignalingFilterService, allow-first before prefix/reputation/assistant) and device (local-list-filter.ts, indexed equality, whitelist precedence). Wired in TelephonyWebhookController (ALLOW �� answer+ringback skip screening, BLOCK �� reject + BLOCKED_BLACKLIST). Gates green; apply ListMembership migration for live sync.

- **Device answer path wired (resolved 2026-10-15, Spec 014 Tasks 1 E).** The
  device half of answering a screened call is now in code. A self-managed Android
  `ConnectionService` Expo Module (`apps/mobile/modules/telecom-call/`) presents a
  **system incoming-call screen** and reports `answered`/`declined`/`disconnected`;
  `telecom-call-port.ts` is the JS seam (with a no-native fallback that selects the
  in-app overlay, RF-11); `TelnyxVoiceSession` places the device's WebRTC leg over
  the SDK and exposes its `call_control_id`; `WebRtcCallManager` reports that leg
  and credential to `POST /calls/:id/answer` at the moment the media path is live
  and treats a refused bridge as a failed connect (RF-4, RF-10);
  `TakeoverCoordinator` is the single place the realtime frame and the FCM push
  converge, guaranteeing one surface per call and handing an answered offer to
  `ActiveCallScreen` (RF-12, RF-13, RF-14). `create-call-manager.ts` assembles the
  manager over the adapter, a no-op audio route, `declineCall`, and `NOOP_FOREGROUND_CALL`.
  Mobile gates green: **34 suites, 353 tests**, typecheck and lint exit 0 (one
  pre-existing warning). **Still not verified:** the native compile, the lock-screen
  ring/answer, two-way audio, and the bridge destination  Eall Task 6 (device) or
  the cockpit of the Telnyx items below. The cold-start answer handoff and the two
  Spec 014 deferrals (foreground service, native speaker route) are under Blocked.
- **Real FCM transport (resolved 2026-10-10).** The background wake path is wired
  end to end in code. Backend: `FcmTakeoverPushService`
  (`apps/api/src/modules/telephony/services/fcm-takeover-push.service.ts`) sends a
  data-only high-priority push via `firebase-admin` (`FirebaseAdminMessagingClient`
  behind the `FcmMessagingClient` port), addressing the recipient by `userId` and
  reading `User.fcm_token`; `TAKEOVER_PUSH` is bound by a factory to the real
  service when the three `FIREBASE_*` vars are present, else the logging fallback.
  The device registers its token with `PATCH /users/me/fcm-token` and clears it on
  sign-out (`DELETE`), enforced one-device-per-user through `UserController`
  (`JwtAuthGuard`); `User.fcm_token` migration `20261010090000_add_fcm_token_to_user`.
  Mobile: `@react-native-firebase/messaging` (v26 modular) is installed,
  `firebase-messaging.ts` registers `createTakeoverIntentHandler` via
  `setBackgroundMessageHandler` from `index.ts`, and `DeviceTokenSync` is driven by
  `AppNavigator` for the session lifetime. **What is still not verified is the
  wake-to-UI on a real device** (see Blocked)  Ethat needs a Firebase project,
  `google-services.json`, a prebuild, and the native full-screen launcher. Setup:
  `docs/fcm-setup.md`. Gates: api 662 unit / 140 e2e, mobile 255; typecheck, lint,
  build clean.
- **Mobile realtime channel, session restore and offer screen (resolved
  2026-10-10).** The foreground fast-path of Spec 008 RF-1 now reaches the device:
  `apps/mobile/src/realtime/realtime-client.ts` opens the `/realtime` WebSocket
  with the access token as a Bearer header (URL derived from `API_BASE_URL`,
  `http`→`ws` / `https`→`wss`), reconnects with backoff re-reading the token, and
  parses an `active_call_takeover` frame into the same `ActiveCallTakeoverPayload`
  the FCM seam produces  Eit reuses `isActiveCallTakeoverPayload`/`toTakeoverPayload`
  from `call-intent.ts`, so the socket and a push converge on one shape. The
  transport is a port, so the parsing and reconnection logic is fully tested with a
  fake socket. `AppNavigator` now restores a stored session on boot (`loadSession`),
  opens the channel for the session's lifetime, and navigates to a new
  `TakeoverOfferScreen` (Contestar/Rechazar from `ANSWER_ACTION_LABELS`, RF-10/RF-25)
  when a takeover arrives; Decline calls the real `POST /calls/:id/decline`, and
  `answerCall`/`declineCall` clients were added. `REALTIME_PATH` moved into
  `@moshimoshi/shared` and the API constant re-exports it, so the client and server
  share one literal. **Answering is still a seam** (see Blocked): with no answer-leg
  control channel, `AppNavigator.onAnswerOffer` is a no-op. Mobile gates green: 236
  tests (25 suites), typecheck and lint clean; shared 70 tests; api 648 unit.
- **Spec 009 backend complete (resolved 2026-10-10).** The answer-offer lifecycle
  landed end to end on the server: `AnswerOfferService` (`apps/api/src/modules/
  telephony/services/answer-offer.service.ts`) implements `ScreeningHandoffPort`,
  so a human verdict from the Spec 006 acoustic stage now creates a 15-second
  offer, signals the device, and concludes the call on Answer, Decline, expiry,
  caller hangup or an undeliverable offer (withdraw + hang up + record `MISSED`
  without waiting). `AnswerOfferRegistry` owns the deadline; `CallActionController`
  exposes authenticated `POST /calls/:callControlId/answer` and `/decline`; the
  hold tone now starts on `call.initiated` and is stopped on every exit. The
  `LoggingTakeoverPushService` default is what makes an offer undeliverable until
  a real FCM transport replaces it. Backend gates green: 648 unit, 134 e2e.
- **Spec 009 mobile takeover policy (resolved 2026-10-10).** `ActiveCallScreen`
  no longer presents a call as active until the native session reports
  `connected` (RF-22), and `WebRtcCallManager` only records the call once it is
  (`acceptTakeover` checks `getState().connectionState`). A failed connect calls a
  new `TakeoverFailurePort.apologyAndTerminate` (RF-21), and a new
  `ForegroundCallPort` is started on connect and stopped in the single `teardown`
  exit that also resets the audio route and disconnects the session (RF-18,
  RF-20). The policy is fully tested; the native transports behind the two ports
  are not built and remain under Blocked. Mobile gates green: 212 tests, 23
  suites, typecheck and lint clean.
- **Cold-install migration path (resolved 2026-10-02).** All 8 migrations were
  dropped into an empty database and applied from zero; the resulting schema was
  checked against what the code expects (8 tables, `Call` 11 columns,
  `BlockedPrefix` 7 columns, 15 unique indexes, 6 foreign keys), the real Prisma
  client was run against it, and re-running `migrate deploy` is a clean no-op.
  Fresh clones are safe.

---

## Blocked  Eneeds credentials or hardware

These cannot be closed from this machine. Each one hides real risk.

### Telnyx live integration (highest value)

Every telephony assumption in Specs 004 E08 was verified against Telnyx's
*documentation*, never against Telnyx itself. If any assumption is wrong, the
failure surfaces in production rather than in CI.

- [ ] **A real Telnyx-signed webhook passes `TelnyxWebhookGuard`.** The Ed25519
      scheme, the `{timestamp}|{rawBody}` payload, and the raw 32-byte base64
      public key were all read from docs. Never exercised against a request
      Telnyx actually signed.
- [ ] **`answer`, `streaming_start`, `playback_start`, `bridge`, `hangup`,
      `reject` are accepted**, and the JSON bodies this repo sends are correct.
      `bridge` in particular (RF-3) is the least-verified call we make.
- [ ] **Media streaming delivers the audio format assumed by the DSP.** The VAD,
      tone detector, and acoustic extractor were tuned against synthesized PCM,
      never against real carrier audio.
- [ ] **A real inbound call produces a real `Call` row** end to end.
- [ ] Ringback tone plays audibly to a real caller (RF-2).
- [ ] **Needed:** `TELNYX_API_KEY`, `TELNYX_CONNECTION_ID`, an application ID, and
      a test number that accepts inbound calls.

### Android device or emulator

Three capabilities are implemented as seams with faithful fakes. The logic is
tested; the native behaviour is not.

- [ ] **The answer path is backend-dialled now  Eonly the live Telnyx path is
      unverified (rewritten 2026-10-20, Spec 014).** The device no longer places
      its own leg. `POST /calls/:id/answer` is consent only; the backend
      recovers the user's WebRTC credential from `telephonyTokenLog`, dials
      `sip:<gencred>@sip.telnyx.com` through the Call Control application
      (`TELNYX_CALL_CONTROL_APP_ID`), and bridges once the dialled leg's
      `call.answered` webhook arrives (`DeviceSipBridgeService`). On the device,
      `TelnyxVoiceSession` registers, answers the genuine inbound invite that
      arrives as the dial, and reports connected when its `telnyx_call_control_id`
      is assigned; `beginOffer` pre-warms the registration to close the
      dial-before-register race. What remains live-unverified: invite delivery to
      a registered device and the two-way audio after the bridge.
- [ ] **FCM background wake (Task 3, RF-1).** The JS is done
      (`@react-native-firebase/messaging` installed, background handler registered,
      device token registered), and the native self-managed `ConnectionService`
      module now exists (`apps/mobile/modules/telecom-call/`, Spec 014 Task 1) with
      `createSystemTakeoverLauncher` wired at `index.ts`. What is **unverified** is
      the "Done when": a locked device waking to the **system incoming-call screen**
      and being answerable from the lock screen. That needs a Firebase project,
      `google-services.json`, an `expo prebuild`, a physical device, and the native
      module compiled. Setup: `docs/fcm-setup.md`.
- [x] **The mobile Answer action is no longer a seam (resolved 2026-10-15, Spec
      014; rewired 2026-10-20 for the backend-dialled device leg).** Tapping
      "Contestar" now connects: `TakeoverCoordinator` hands the offer to
      `ActiveCallScreen`, which calls `WebRtcCallManager.acceptTakeover`; the
      manager kicks the SDK registration, POSTs the consent-only `answerCall`,
      and the session adopts the backend-dialled invite; a failed connect is
      reported to the user (a refused consent lets the backend conclude the
      call). `AppNavigator.onAnswerOffer` is kept only as an injected test
      seam. What remains unverified is the real media handshake on a device.
- [ ] **FCM background wake is the other half of RF-1.** With the socket client
      above, the foreground path works, and the FCM handler + token registration now
      exist; the remaining gap is the native screen being driven on a real device
      and the external Firebase setup (see the Android section below and
      `docs/fcm-setup.md`).
- [ ] **Cold-start answer handoff (Spec 014 RF-4).** The FCM background handler
      presents the system screen directly, so if the app process is not alive when
      the user answers, the coordinator was never told the offer and the
      conversation does not start. The foreground path (realtime frame, or a
      foregrounded push) is covered. Closing this needs a design decision  Ea
      queryable pending call on the native module, or a relaunch that carries the
      `callControlId`  Eso it is left open rather than invented.
- [ ] **Native WebRTC handshake (Task 5, RF-3, RF-17).** Budgets are asserted
      against a port. Real bidirectional audio in < 2.0 s is unverified.
- [ ] **Foreground service, apology wiring, and native audio route (Spec 009 RF-20,
      RF-21; Spec 008 RF-9/RF-10).** The apology on a failed connect is now wired to
      the real `POST /calls/:id/decline` in `create-call-manager.ts`, and the audio
      route has a no-op port. Two native transports remain absent, both deliberately
      **deferred by Spec 014**: the Android **foreground service** that keeps an
      answered call alive while the screen locks (Spec 009 RF-20), and the native
      **speaker-route** switch (Spec 008 RF-9/RF-10). Also unverified: mute genuinely
      stopping outbound audio while inbound continues (RF-8, RF-16)  Easserted
      against a fake track, never heard.
- [ ] `expo prebuild` has not been run since `app.json` gained the
      `@react-native-firebase/app` plugin, `android.googleServicesFile`, the
      `expo-notifications` plugin, and the four Android permissions. A prebuild is
      required before the FCM native path can be tested.

### CI

- [ ] **No workflow has ever run on GitHub.** `api.yml` and `mobile.yml` are
      validated statically by `actionlint` and by running every command locally,
      but never executed on a runner.
- [ ] `gh` is not installed here, so run results cannot be inspected directly.

---

## Known quality limits (not bugs, but honest ceilings)

- [ ] **The energy VAD (Spec 005) fails on loud music.** It filters low-level line
      hiss  Ethe spec's stated background-noise case  Ebut classifies music as
      speech. A spectral or neural detector is the fix. Measured against Silero:
      the neural model detects real speech and **ignores** this project's
      synthetic `speechFrame()`, so adopting one requires replacing the fixtures.
- [ ] **The robocall classifier (Spec 006) is calibrated against synthetic
      signals**, whose degeneracy is known by construction. Real marketing audio
      has some intonation and will score *lower* than the synthetic case, so the
      0.80 threshold sits deliberately close to the boundary. Real calibration
      needs labelled audio this repository does not have.
- [ ] **The audio fixture is a synthesized voice.** `speech-zira-16k.wav` is
      SAPI output; Silero registers only ~5 % of it as speech. A human recording
      would be a materially stronger fixture.
- [ ] **Robocall accuracy, ringtone fidelity, and audio distortion** need human
      judgement. No amount of automation settles them.

---

## Design decisions taken without explicit sign-off

Each is documented in the relevant `tasks.md` and was reversible at the time.

- [ ] **Spec 008's bridge was originally wrong and has been corrected.** It
      resolved a `WEBRTC_CONNECTION_ID` setting and dialled
      `sip:{connectionId}@voice.telnyx.com`. Telnyx bridges two existing legs and
      documents the SIP URI as `username@sip.telnyx.com`, so both the variable and
      the URI shape were invented. The variable has been deleted and the bridge
      now takes both leg ids, with the user's leg coming from the device. **The
      follow-on work this exposed is listed under "Blocked" above.**
- [ ] **A network drop is recorded as `CALLER_HANGUP`** (RF-14).
      No stored status means "the user's phone lost signal"; the UI distinguishes
      it with a Spanish banner. A dedicated status would be more honest in the
      record and costs one migration.
- [x] **The realtime takeover channel is now a per-user WebSocket server, not a
      broadcast.** `RealtimeServer`
      (`apps/api/src/modules/telephony/realtime.server.ts`) owns a `ws` server at
      `/realtime` on the API HTTP port, authenticating the upgrade with the
      `Authorization: Bearer <access token>` header (HS256, `tokenType: 'access'`,
      shared secret) and keeping a `userId`-scoped registry, so a caller's number is
      never delivered to another account. It is bound to `TakeoverSignalPort`, and
      `emitTakeoverAvailable` now returns whether any socket actually received the
      frame instead of assuming success. This closes the "does not broadcast"
      decision below: Telnyx's call event stream was never user-scoped, so an
      own registry was the only correct transport. Both halves are now in place:
      `RealtimeClient` opens the socket from the app and `AppNavigator` feeds its
      frames into `TakeoverCoordinator`. **The socket's live behaviour against the
      ALB is still unverified.**
- [ ] **The FCM push port returns `false` when no credentials are configured.**
      With the three `FIREBASE_*` vars present the real `FcmTakeoverPushService` is
      bound and reports delivery; without them the logging fallback reports
      undeliverable, which is the correct no-credentials state. RF-1's background
      path is implemented but its end-to-end wake is still unverified (see the
      Android section).
- [ ] `RINGBACK_TONE_URL` is unset by default, so ringback is silent until an
      operator configures an asset.

---

## Engineering debt

- [x] **Spec 017 Task 1 is implemented (2026-10-28).** `DirectReceptionService` dials the device leg on
      the allow verdict and on Spec 020's `DIRECT_RING`, with the mailbox as the failure path.
- [ ] **The temporary exception is not consulted on the native path.** `local-call-decision.ts`
      encodes the precedence (whitelist, blacklist, exception, prefix) and is tested, but nothing
      calls it: the offer path only uses the window to decide how the surface is presented.
- [x] **Spec 017 direct ring implemented, foreground and background.** The cloud announces the call
      by push (`direct_call_ringing`), waits `DIRECT_RING_REGISTER_DELAY_MS` (1500 ms), then dials
      the device leg. In the foreground the app registers, presents and accepts through the existing
      flow; with the app backgrounded or locked the native receiver draws the call screen, a
      `shortService` foreground service holds the process for the ring window (45 s), and the headless
      task registers and reports the accept or decline.
- [ ] **The background ring window is unverified on a device.** The service starts from the FCM
      receive path (a high-priority message is an allowed background start) and stops when the ring
      ends. If a vendor ignores `shortService` exemptions or the OEM kills the process anyway, the
      leg drops while the screen rings — the caller still reaches the mailbox, but the ring is dead.
- [x] **Spec 007's screen is now reachable.** `ConfigurationScreen` routes to
      `BlockedPrefixesScreen` and `BlacklistWhitelistScreen`, and `CallHistoryScreen` is the history
      tab. The earlier "not mounted" note is resolved.
- [x] **The `MediaSocket`/`L16` question is resolved by deletion (2026-10-29).** Specs 005/006 were
      superseded: the VAD/robocall pipeline, the `/media` WebSocket server, `CallStreamingService` and
      the `streaming_start` command are gone, so nothing depends on the codec Telnyx would have used.
- [ ] **Carrier deepfake detection is unverified live.** The answer command carries the
      `deepfake_detection` object with a 45 s `timeout` and 60 s `rtp_timeout`, and the two result
      webhooks are parsed, stored and applied. Only a `silence_timeout` has ever arrived; no `real` or
      `fake` verdict has been observed. If the parameter is rejected the answer is retried without it,
      which means a silent regression to "no detection" that only a log line records.
- [ ] **An offer can still be dispatched after the caller hangs up.** `beginScreening` creates the
      offer, awaits the identity lookup and notification send, and does not re-check the registry
      state in between. A hangup during that window withdraws the offer but the pending push and the
      "Offered" log still happen, and `finalizeName` then speaks the reason prompt into a dead call
      (HTTP 422 logged as an error). Observed on 2026-11-02; the silence fix removes the usual trigger,
      but the race remains for a genuine caller hangup.
- [ ] **`InMemoryPrisma` backs every e2e suite.** Hermetic and fast, but it
      cannot prove the schema's unique indexes or the real query plans. Only the
      perf suite touches real Postgres.
- [ ] **`APP_MODULE` wiring is asserted only by booting.** No test fails if a
      provider is silently dropped from a module, which is how the Spec 008
      `ConfigService` DI break reached a green-looking state.
- [ ] The Windows CRLF churn is settled by `.gitattributes`, but files already
      committed before it still need `git add --renormalize .` if line endings
      ever show up in a diff.

---

## Environment assumptions that will bite a collaborator

- [ ] **Node 22 and pnpm 11.5.1 are pinned only in the CI workflows**, not in
      `package.json` (`engines` / `packageManager` are absent).
- [ ] **PostgreSQL 16 must be reachable at `DATABASE_URL`.** Local setup is
      `scripts/setup-local-db.ps1`; the perf database additionally needs
      `-Perf`.
- [ ] **The e2e suites need `TELNYX_PUBLIC_KEY` present but do not need it to be
      real**  Eeach call-control suite generates its own Ed25519 pair.
- [ ] **Tests that assert timing use wall-clock budgets** (50 ms, 200 ms, 1 s,
      2 s). On a heavily loaded or throttled machine these are the most likely
      source of flakes, and they have flaked before.