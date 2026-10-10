# TODO — Known Problems, Gaps, and Pending Work

Living list of everything that is **not** done, **not verified**, or knowingly
imperfect. Newest entries first within each section.

Update this file in the same change that introduces or resolves an item.

---

## Verified since this file was created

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
  wake-to-UI on a real device** (see Blocked) — that needs a Firebase project,
  `google-services.json`, a prebuild, and the native full-screen launcher. Setup:
  `docs/fcm-setup.md`. Gates: api 662 unit / 140 e2e, mobile 255; typecheck, lint,
  build clean.
- **Mobile realtime channel, session restore and offer screen (resolved
  2026-10-10).** The foreground fast-path of Spec 008 RF-1 now reaches the device:
  `apps/mobile/src/realtime/realtime-client.ts` opens the `/realtime` WebSocket
  with the access token as a Bearer header (URL derived from `API_BASE_URL`,
  `http`→`ws` / `https`→`wss`), reconnects with backoff re-reading the token, and
  parses an `active_call_takeover` frame into the same `ActiveCallTakeoverPayload`
  the FCM seam produces — it reuses `isActiveCallTakeoverPayload`/`toTakeoverPayload`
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

## Blocked — needs credentials or hardware

These cannot be closed from this machine. Each one hides real risk.

### Telnyx live integration (highest value)

Every telephony assumption in Specs 004–008 was verified against Telnyx's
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

- [ ] **No control channel exists for Spec 008's takeover bridge.** Telnyx bridges
      two *existing* legs rather than dialing the user, so the app must place a
      call and report its `call_control_id` upward. None of that exists: there is
      no `client.newCall()`, no channel to the backend, no endpoint accepting a leg
      id, and no code releasing both legs on hangup. The backend half is done and
      correctly refuses with `missing_user_leg` meanwhile. **Spec 008 cannot be
      tested end to end until this is built** — do not budget device time for it
      first.
- [ ] **FCM background wake (Task 3, RF-1).** The JS is done
      (`@react-native-firebase/messaging` installed, background handler registered,
      device token registered). What is **unverified** is the task's "Done when": a
      locked device waking to the full-screen intent. That needs a Firebase project,
      `google-services.json`, an `expo prebuild`, a physical device, and the native
      `TakeoverScreenLauncher` (a `ConnectionService` activity) — today's launcher
      logs. Setup: `docs/fcm-setup.md`.
- [ ] **The mobile Answer action is a seam (Spec 009 RF-5, RF-21).** The realtime
      client, boot-time session restore and the answer-offer screen now exist, and
      Decline is wired end to end, but answering still cannot connect: the app has
      no way to place the user's WebRTC leg and report its `userLegId` (the answer
      leg channel above), and no native implementation behind `TakeoverFailurePort`
      or `ForegroundCallPort`. Until then `AppNavigator`'s `onAnswerOffer` prop is a
      no-op, so tapping "Contestar" returns to the dashboard without connecting.
- [ ] **FCM background wake is the other half of RF-1.** With the socket client
      above, the foreground path works, and the FCM handler + token registration now
      exist; the remaining gap is the native full-screen launcher and the external
      Firebase setup (see the Android section below and `docs/fcm-setup.md`).
- [ ] **Native WebRTC handshake (Task 5, RF-3, RF-17).** Budgets are asserted
      against a port. Real bidirectional audio in < 2.0 s is unverified.
- [ ] **Foreground service and apology ports (Spec 009 RF-20, RF-21).** The
      manager starts a `ForegroundCallPort` on connect and calls
      `TakeoverFailurePort.apologyAndTerminate` on a failed one, and both are
      asserted against fakes. Neither native transport exists: no Android
      foreground service with an ongoing notification, and no HTTP call from the
      device that makes the backend apologise to the caller and hang up. The
      apology also depends on the missing answer-leg channel above, which is what
      would carry the `userLegId` to the backend in the first place.
- [ ] **Native audio-route switch (Task 8, RF-9, RF-10).** Earpiece ↔
      loudspeaker in < 200 ms is unverified.
- [ ] **Mute genuinely stops outbound audio while inbound continues (RF-8,
      RF-16).** Asserted against a fake track; never heard.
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
      hiss — the spec's stated background-noise case — but classifies music as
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
      own registry was the only correct transport. **The backend half is done; the
      mobile client that opens this socket is not yet written** (see the Android
      section).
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

- [ ] **Spec 007's screen is not mounted in `AppNavigator`.** Neither is
      `BlockedPrefixesScreen` nor `CallHistoryScreen`'s route beyond what Spec 004
      added. The features are implemented and tested but not reachable in the app.
- [ ] **The `MediaSocket` WebSocket server exists but its audio format is
      unverified.** `media-stream.server.ts` attaches a `ws` server to the API's
      HTTP port at `/media` (Spec 005 RF-1), upgraded on the shared listener so
      the ALB can route it. The two `streaming_start` bugs it was built alongside
      are fixed — the invalid `stream_bidirectional: 'inbound'` parameter and the
      PCMU/16 kHz-PCM codec mismatch are now `stream_track: 'inbound_track'` and
      `stream_codec: 'L16'` — but that Telnyx honours `L16` in production is still
      unverified (see "Blocked" above).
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
      real** — each call-control suite generates its own Ed25519 pair.
- [ ] **Tests that assert timing use wall-clock budgets** (50 ms, 200 ms, 1 s,
      2 s). On a heavily loaded or throttled machine these are the most likely
      source of flakes, and they have flaked before.