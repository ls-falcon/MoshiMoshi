# TODO: Known Problems, Gaps, and Pending Work

Living list of everything that is **not** done, **not verified**, or knowingly
imperfect. Newest entries first within each section.

Update this file in the same change that introduces or resolves an item.

---

## Verified since this file was created

- **Voicemail audio now downloads automatically and survives an expired provider link (2026-11-19).** The
  inbox, a foreground `voicemail_ready` push, an app resume and a best-effort background pass now sweep every
  `PENDING_DOWNLOAD` message. The transfer writes to a `.part` file and is moved into place only after a
  successful response. `GET /voicemails/:id/audio` refreshes the provider link from `recording_id`, so a
  download attempted after the original link expired still works, and the notification downloads before
  opening the player. Gates green (API 746 unit, e2e 143, mobile 557; lint, typecheck and API build). **Still
  unverified:** a message recorded, downloaded and deleted end to end on a device.

- **Speaker route and mute controls wired (2026-11-19).** The Altavoz switch was a no-op port, and the mute label
  never changed because the manager did not notify subscribers. The app now ships a local `AudioRoute` Expo
  module (API 31+ `setCommunicationDevice`, legacy `isSpeakerphoneOn`, Bluetooth released when the loudspeaker is
  forced), and both controls update their state only after the native change is applied. Gates green (mobile 545;
  release APK built with the module). **Still unverified:** a live call on a device — the loudspeaker must be
  audible and the caller must stop hearing the user when muted.

- **Answer speaks a wait phrase and opens the connecting screen immediately (2026-11-19).** A screened caller
  heard silence between the user's Answer and the bridge, which takes seconds while the device leg is dialled and
  joined. The backend now speaks "Gracias. Por favor espera." on the caller leg before the dial, and a failed
  synthesis no longer blocks the answer. The app replaces the offer with the existing `Conectando…` screen in the
  same render instead of awaiting the native dismissal first, so the shell no longer flashes between the two.
  Gates green (API 739 unit, e2e 143, mobile 541). **Still unverified:** a live call on a device; the phrase is
  synthesized per answered call, unlike RF-19's local assets for the hold tone and goodbye.

- **Voicemail transcription and persistence races addressed (2026-11-18).** Screening-to-mailbox handoffs now reuse the existing Telnyx transcription instead of starting it twice. The mailbox session stays available through its database write, late recording references are checked against the persisted row, and transcription fragments delivered after finalization are appended to the voicemail. API gates passed (738 unit, 143 e2e; lint, typecheck and build). **Still unverified:** live Telnyx calls for the late recording/transcript race.

- **A whitelisted call opened from its notification offered the assistant's phrases (2026-11-10).** Tapping
  the notification body showed the screening surface with the TTS controls, which a whitelisted call must never
  have: no assistant is in it, so the phrases were dead. The push carries the distinction already — the type is
  `direct_call_ringing` — but the native receiver dropped it, so the adopted offer had no `directRing` and the
  screen fell back to the screening variant once the phrase panel stopped requiring a name result. The flag now
  travels end to end (receiver → intent extras → module → port → navigator) and the body tap opens the plain
  offer. In the same pass, `direct_call_ringing` is routed to `presentDirectCall`, which had become unreachable:
  it is the only caller of `DirectRingService.start`, so the ring had been running without the foreground
  service that keeps the SIP registration alive. Gates green (mobile 540). **Still unverified:** both on a
  device — the plain offer from the notification, and the ring surviving with the service running.

- **A long-running app kept a credential the backend refused to dial (2026-11-10).** A whitelisted call
  logged `No live telephony credential for user 6` and went to the mailbox: the app had been sitting in
  recents for over an hour, the WebSocket survived, and `connect()` early-returned on "already connected",
  so the one-hour credential was never renewed. The expiry guard then declined to dial an expired SIP
  identity — correct, but it left no path to ring. `TelnyxSession` now reports `needsRefresh()` when the
  grant is within five minutes of expiry, and both `connect()` paths rebuild the registration and mint a
  new credential on the push that brings the offer in. Gates green (mobile 539). **Still unverified:** a
  whitelisted call after the app has been open for more than an hour; a cold app mints a fresh credential
  already. Operational note: `DIRECT_RING_REGISTER_DELAY_MS=2500` on the instance gives the forced
  reconnect room before the dial; the 1.5 s default plus the `D11` retry usually covers it.

- **The notification carried a bare offer, and a late client could miss it entirely (2026-11-09).** A takeover
  opened from the notification showed the three actions but no name result, no reason and no phrase controls: the
  FCM projection dropped `nameMatch` and `callerIdentity`, the native receiver read only three strings, and the
  screen gated the phrase panel on `nameMatch` (which the notification path never set). The offer now travels
  whole — `buildFcmData` serialises both fields, `ScreeningCallReceiver` reads them plus `deadlineAt`,
  `PendingIncomingOffer`/`IncomingCallNotification` carry them in the intent, and `TelecomCallModule` returns
  them so `AppNavigator` adopts a complete payload. The phrase panel is gated only on "not a direct ring", because
  every real offer exists after the name stage and Spec 021 RF-22 is enforced by the speech endpoint. A new
  `GET /calls/screening/active` replays the open offer plus its transcript to any client that connects late or
  returns to the foreground, and the app reads it on mount and on resume. Gates green (shared 133, API 731,
  e2e 143, mobile 536). **Still unverified:** the notification path and the replay on a physical device — both
  need the next APK build.

- **A direct-ring dial could race the device's registration (2026-11-09).** A whitelisted call was refused by
  Telnyx with `403 - Destination Number is invalid D11`, one second after the app had minted a fresh
  credential (token log `issued_at 17:12:16.904`, dial `17:12:17`), so the caller went to the mailbox. The
  fixed `DIRECT_RING_REGISTER_DELAY_MS` (1.5 s) assumes a warm app: a cold start spends that window fetching
  the token and opening the socket, and Telnyx resolves the SIP identity at dial time. The dial now retries
  once after 900 ms, but only for a D11 refusal — auth and transport failures stay final. In the same pass,
  `latestSipUsername` now ignores expired credentials (`expires_at > now`) instead of dialling a dead one, and
  `TelnyxSession.connected` now means "the socket is live" rather than "a client object exists": the SDK does
  not reconnect after `telnyx.client.error` (`Software caused connection abort`, which the app had logged), so
  the old check left the session looking registered for the rest of the process. A dead socket now rebuilds the
  registration on the next `connect()`, and one lost mid-call is reported as a network drop. Gates green (API
  725, e2e 143, mobile 533). **Still unverified:** a cold-start whitelist call on a device, and whether the retry
  is enough for the slowest cold start.

- **Incoming calls ring and vibrate (2026-11-08).** Two independent defects kept every offer
  silent: the foreground path returned before presenting anything (no notification, so no sound
  at all), and the background path depended on a notification channel whose sound Android freezes
  at creation — a channel created by an earlier build, or muted by the user, stayed silent forever.
  A channel sound is also a one-shot, not a ring. The ring is now owned by the app
  (`CallRinger`): a looping ringtone plus a repeating vibration, started from the presenter before
  the foreground branch, stopped on answer, reject, teardown and every coordinator dismissal, with
  a 30 s cap. It follows the ringer mode ("vibrate when ringing", silent mode) and Do Not Disturb.
  The channel moved to `incoming_screened_calls_v2` (legacy channel deleted) and is silent on
  purpose, and `android.permission.VIBRATE` is now declared. Gates green (mobile 528). **Still
  unverified:** every one of these paths needs a device build (`expo prebuild` + dev client) —
  foreground ring, background ring, locked screen, silent mode, DND, and the stop on answer,
  decline and deadline.

- **Whitelisted call answered and then dropped, and a voicemail that never existed (2026-11-06).** The
  backend log showed a direct-ring call concluded `USER_ANSWERED` one second after the tap, no
  `call.answered` on the dialled leg, and 30 s later a mailbox handoff with `speak`/`record_start` both
  422. The device logcat showed the cause: the app built a **second** `TelnyxRTC` client when the user
  answered, which reattached the stored session, and the gateway answered the ringing leg with
  `bye ... cause DESTINATION_OUT_OF_ORDER, sipCode 502` — the invitation was destroyed before the answer
  could reach it. Fixed: one live-call manager per session, shared by the FCM pre-warm and the answer
  (`AppNavigator`), call-scoped end-of-call notifications, and the dialled leg no longer filtered out by
  `direction` (Telnyx reports it as `display_direction: 'outbound'`). Server side: the bridge's answer
  wait is settled when the dialled leg ends, the caller is no longer hung up with a leg that never
  answered, the mailbox is skipped for a caller who is already gone, no voicemail row or push is created
  when the carrier refused the recording, the consent tap no longer marks the call answered, and a call
  can no longer be projected as ending before it started. Gates green (API 721, e2e 143, mobile 524).
  **Still unverified live:** a whitelisted call taken end to end after the fix.

- **A blocked call was presented to Telnyx nine times for one dial (2026-11-06).** The portal showed nine
  `call.initiated` deliveries, nine distinct SIP `Call-ID`s, from four different Peerless Network
  interconnects, for a single attempt — the refusal was `CALL_REJECTED` (SIP 403), which a wholesale
  carrier reads as a route failure and hunts around. The refusal on the blacklist and prefix paths is now
  `USER_BUSY` (486), the same "busy" the caller already heard. Unbilled on the Telnyx side; the history
  correctly recorded nine real legs. **Still unverified:** whether 486 ends the retry ladder, and what the
  originating carrier bills for the re-routed attempts.

- **Screening interaction corrected (2026-11-04).** The interrupted reason question is no longer
  repeated; a phrase is refused during the name stage and held until the caller replies, or 10 s of
  caller silence. The decision window restarts on each phrase and on every accepted caller fragment
  once the assistant has been used, capped at three minutes from the offer; an answered call carries
  no deadline. The name stage finalises 0.8 s after the transcript matches the profile, and the reason
  question is spoken before the offer is provisioned, removing the ~6 s gap between the caller's name
  and the question. The cancelled question's own `call.speak.ended` is told apart from the phrase's by
  count and event id, because Telnyx stamps both with the latest `client_state`. Gates green
  (shared 133, API 712, e2e 143, mobile 509). **Still unverified live:** the new windows, gates and
  latency, and a real `real`/`fake` deepfake verdict.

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

## Blocked: needs credentials or hardware

What remains here needs hardware, a live carrier verdict, or a device.

### Telnyx live integration

Verified on real calls (2026-11-04): signed webhooks pass the guard, `answer`, `speak`, `playback_start`,
`bridge`, `hangup` and `reject` are accepted, a real inbound call produces a `Call` row in RDS, and the
ringback tone is audible to the caller.

- [ ] **A cold-start whitelist call has not been re-tested.** After the next mobile build (a release APK is the
      honest test — Metro reloads are what produced the socket abort), call the whitelisted number with the app
      definitely not running and confirm the device rings instead of the caller going to voicemail. Watch for a
      second `dial` line in the API log: it means the retry fired.
- [ ] **The call ring has not been heard on a device.** After the next build, walk the matrix from      Spec 014 RF-19: app in the foreground, app backgrounded, device locked, silent mode, Do Not
      Disturb, then answer / decline / deadline and confirm the ring stops each time. One more
      scenario: with the in-app offer ringing, press Home — the notification must appear once, its
      Answer must connect, its Decline must reject without opening the app, and both the ring and
      the notification must disappear at the deadline.
- [ ] **The 486 refusal against a re-routing carrier is unverified.** Dial a blacklisted number once
      after the deploy and count the `call.initiated` deliveries for that minute in
      `Debugging → Webhook Deliveries`: one delivery means the ladder stopped, nine means Peerless
      re-routes on 486 too and the caller needs to hear an announcement instead of a refusal.
- [ ] **Carrier deepfake detection is unverified live.** The answer command carries the
      `deepfake_detection` object with a 45 s `timeout` and 60 s `rtp_timeout`, and the result webhooks
      are parsed, stored and applied. Only a `silence_timeout` has arrived; no `real` or `fake` verdict
      has been observed. If the parameter is rejected the answer is retried without it, which is a
      silent regression to "no detection" that only a log line records.
- [ ] **Voicemail auto-download still needs a handset walk.** The device now downloads pending messages
      automatically from the inbox, a foreground push, an app resume and a best-effort background pass, and
      the API refreshes the provider URL from `recording_id` so a delayed download still works. The
      `downloaded` confirmation and the cloud-copy deletion have not been exercised end to end on a device.

### Android device or emulator

What remains is native behaviour that only a real device can prove.

- [x] **Backend-dialled answer verified on a real call (2026-11-04).** `POST /calls/:id/answer` is
      consent only; the backend dials the device's WebRTC identity and bridges on the dialled leg's
      `call.answered`. A live call was answered, bridged and concluded `USER_ANSWERED`.
- [ ] **Two-way audio quality.** One caller reported choppy audio mid-call. Not reproduced
      deliberately; network, device and the bridge are all candidates.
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
- [ ] **Foreground service (Spec 009 RF-20).** The native **speaker route** now
      ships as a local Expo module (`AudioRoute`, API 31+
      `setCommunicationDevice`, legacy `isSpeakerphoneOn`), and mute is wired to
      the SDK with the UI state updated only when the change is applied. Both
      still need a device test: the loudspeaker must be audible, and the caller
      must stop hearing the user when muted (RF-8, RF-9, RF-10, RF-16). The
      Android **foreground service** that keeps an answered call alive while the
      screen locks remains absent, deliberately deferred by Spec 014.
- [x] **`expo prebuild` runs and the app builds.** `android/` is generated from `app.json`, the
      development client builds, and the Gradle heap comes from `plugins/with-gradle-jvmargs.js`.
      The FCM native path still needs a device test.

### CI

- [x] **Both workflows run on GitHub.** `api.yml` and `mobile.yml` execute on every push that touches
      their paths; the API pipeline builds the image, pushes to ECR and deploys over SSM.
- [ ] `gh` is installed but not authenticated on this machine, so runs are inspected in the browser.

---

## Design decisions taken without explicit sign-off

Each is documented in the relevant `tasks.md` and was reversible at the time.

- [x] **The assistant does not repeat an interrupted question (2026-11-04).** Spec 021 RF-6 was
      revised: the caller keeps the floor, and the reason window opens when the phrase supersedes
      the question.
- [x] **The name stage is mandatory (2026-11-04).** A phrase is refused while the name question is
      asked or answered; Decline and Voicemail stay available.
- [x] **A reply gate with a silence escape (2026-11-04).** After a phrase the user waits for the
      caller, or 10 s of silence, before sending another.
- [x] **The decision window follows the exchange, capped at three minutes (2026-11-04).** Every
      phrase and accepted caller fragment restarts it; an answered call has no deadline.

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
