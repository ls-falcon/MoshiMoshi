# TODO — Known Problems, Gaps, and Pending Work

Living list of everything that is **not** done, **not verified**, or knowingly
imperfect. Newest entries first within each section.

Update this file in the same change that introduces or resolves an item.

---

## Verified since this file was created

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
- [ ] **FCM background wake (Task 3, RF-1).** The task's own "Done when" is a
      locked device waking to the full-screen intent. **Unverified.** Needs
      `@react-native-firebase/messaging` installed — a code change, not just
      config.
- [ ] **Native WebRTC handshake (Task 5, RF-3, RF-17).** Budgets are asserted
      against a port. Real bidirectional audio in < 2.0 s is unverified.
- [ ] **Native audio-route switch (Task 8, RF-9, RF-10).** Earpiece ↔
      loudspeaker in < 200 ms is unverified.
- [ ] **Mute genuinely stops outbound audio while inbound continues (RF-8,
      RF-16).** Asserted against a fake track; never heard.
- [ ] `expo prebuild` has not been run since `app.json` gained the
      `expo-notifications` plugin and the four Android permissions.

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
- [ ] **The realtime takeover channel does not broadcast.** Telnyx's call event
      stream is not user-scoped, so the default signal port logs instead of
      emitting caller details to whoever is listening. RF-1's foreground
      fast-path is therefore **not actually delivered** — a per-user WebSocket
      server is still needed.
- [ ] **The FCM push port returns `false`** (not delivered) until
      `@react-native-firebase/messaging` exists. RF-1's background path is
      likewise unimplemented in practice.
- [ ] `RINGBACK_TONE_URL` is unset by default, so ringback is silent until an
      operator configures an asset.

---

## Engineering debt

- [ ] **Spec 007's screen is not mounted in `AppNavigator`.** Neither is
      `BlockedPrefixesScreen` nor `CallHistoryScreen`'s route beyond what Spec 004
      added. The features are implemented and tested but not reachable in the app.
- [ ] **The `MediaSocket` WebSocket server is still unimplemented.** Task 1 of
      Spec 005 declared the transport seam and left the server out.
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