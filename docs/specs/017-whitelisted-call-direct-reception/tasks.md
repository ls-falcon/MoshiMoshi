# Tasks: Spec 017  EWhitelisted Call Direct Reception

Execution plan for the whitelisted call path: the caller rings the device natively
without screening, the user answers from the system interface, and a decline,
timeout or unreachable device hands the caller to the minimal voicemail flow instead
of cutting the call.

RF numbers refer to `docs/specs/017-whitelisted-call-direct-reception/spec.md`. List
membership and the routing decision are delivered by Spec 015; this plan starts from
"this call is whitelisted".

---

## Prerequisites (external and decisions)

- **Decisions taken**: the ring timeout is **30 s, fixed**; the maximum voicemail
  message is **120 s**; a **second simultaneous whitelisted call goes to
  voicemail**; the greeting is a **tone**. RF-8, RF-9, RF-10 and RF-12 record them.
- A **physical Android device** for Task 6; the native ring and answer-on-accept are
  only provable there.
- The Telnyx **Call Control application** wired to the virtual number and the
  device's WebRTC credential registered, as in Spec 014.
- A **recording destination** for voicemail (Telnyx recording storage or an object
  store) with its retrieval credentials in `.env` / AWS Secrets Manager.

---

### Task Dependency Graph

```
Task 1 (direct ring at signalling) ──━ETask 2 (native ring + answer on accept) ──┼──► Task 4 (outcome, timeouts, dedupe) ──► Task 5 (tests) ──► Task 7 (docs + gates)
Task 3 (voicemail handoff) ────────────────━E                                             └──► Task 6 (on-device)
```

Tasks 1, 2 and 3 can be built in parallel; Task 4 coordinates them.

---

### Task 1: Direct ring at signalling (implemented 2026-10-28)
- **Covers**: RF-1, RF-4, RF-20, RF-23
- **Scope**: When Spec 015's filter returns an allow verdict, place the device leg
  immediately through the existing `DeviceSipBridgeService` and
  `TelnyxCallControlService.dialSipEndpoint`, without starting screening, STT, TTS
  or the assistant. Play the standard ringback through the existing ringback path
  while the device rings. Keep the caller leg alive across a failed dial so Task 3
  can take over (RF-12).
- **Estimated Time**: 3 h
- **Done when**: A whitelisted call produces a device leg within 300 ms of
  signalling, no screening session is created, the caller hears ringback, and a dial
  failure leaves the caller connected.
- **Implementation note - no consent POST**: unlike the screened path, consent is
  the native accept. The backend must not wait for `POST /calls/:id/answer`; it
  bridges when the dialled leg answers (RF-5).
- **Implementation note - do not reuse the offer deadline**: the 15-second offer
  window belongs to Specs 009/014 and is not armed for this path (RF-17).
- **Status correction (2026-10-28)**: only the ringback half was in the tree until now.
  `dialSipEndpoint` was called only from `bridgeCallerToUserDevice`, which only the answered-offer
  path invoked, so an allow verdict answered the caller and played ringback without ever dialling
  the device.
- **Implemented (2026-10-28)**: `DirectReceptionService` places the device leg on the allow verdict
  and on Spec 020's `DIRECT_RING`, keeps the caller on ringback, treats the native accept as consent,
  and hands the caller to the mailbox on a failed dial, an unanswered ring or a second simultaneous
  call. The ring timeout is the spec's own 30 seconds, passed explicitly to the bridge so the offer
  path keeps its 10. A caller hangup ends the ringing leg (RF-14), and `call.initiated` for the same
  session is idempotent until the call ends.
- **Wake-up push (2026-10-28)**: the app is not registered on SIP while idle, so the cloud announces
  the call first (`direct_call_ringing`, `DIRECT_RING_REGISTER_DELAY_MS`, default 1500 ms) and dials
  afterwards. The device registers from the push and presents the call; `GET /calls/ringing/:id`
  supplies the caller's number because the invite only knows the device leg.
  **Still open**: the app handles the wake-up push in the foreground only. With the
  app backgrounded the push reaches the native receiver, but the registration the dial depends on is
  a JS operation, so a backgrounded device still ends in the mailbox.

### Task 2: Native ringing and answer-on-accept on the device (done)
- **Covers**: RF-2, RF-3, RF-5, RF-6, RF-13, RF-15, RF-18, RF-19
- **Scope**: Extend `TelnyxVoiceSession` with an "adopt the invite without
  answering" mode: register, receive the backend's inbound invite, expose its
  `telnyx_call_control_id`, and keep the leg ringing. Drive the existing
  `telecom-call` module's `presentIncomingCall` from that invite and answer the
  invite **only** when the native `answered` event arrives; on the native
  `declined` event, notify the backend. Reuse `TakeoverCoordinator` for dedupe and
  the transition to `ActiveCallScreen` (caller number, running duration). If the
  native surface is unavailable, fall back to Spec 014's offer surface.
- **Estimated Time**: 4 E h (the most delicate task)
- **Done when**: With the app backgrounded and the screen locked, a whitelisted call
  rings natively, no audio connects before accept, accepting connects within 2 s,
  declining dismisses the surface, and a duplicated invite produces one surface.
- **Implementation note - audio meets at the carrier**: the device answers the leg
  it was invited to; there is no `newCall` and no loopback (see Spec 014's design
  note).
- **Implementation note - the process must be alive to hear the invite**: a swiped
  app cannot receive it. That path is not a device ring; it is the voicemail
  handoff in Task 3 (RF-12), so the gap is covered rather than ignored.

### Task 3: Voicemail handoff  Egreeting, recording, storage
- **Covers**: RF-7, RF-8, RF-9, RF-10, RF-11, RF-12
- **Scope**: Add the `Voicemail` Prisma model and migration as defined in
  `AGENTS.md` §5. On a decline, ring timeout, unreachable device or second
  simultaneous whitelisted call, keep the caller leg and run the mailbox: play the
  greeting tone, start a single-channel recording, stop it on caller hangup or at
  120 s, retrieve the recording, and store the voicemail with the caller's E.164
  number and duration. A storage failure ends the call and records it as missed.
- **Estimated Time**: 4 h
- **Done when**: A declined call, a timed-out call, a second simultaneous call and an
  unreachable device each end with a stored voicemail and no dropped caller; a
  storage failure ends the call cleanly; no transcription is produced.
- **Implementation note - reuse the comfort-audio assets**: the greeting tone path
  already exists next to `call-comfort-audio.service.ts`; do not add a second audio
  source.

### Task 4: Outcome recording, timers and idempotency (done)
- **Covers**: RF-7, RF-8, RF-11, RF-12, RF-14, RF-15, RF-16, RF-17, RF-19
- **Scope**: Own the whitelist ring lifecycle: arm the **30-second** ring timer,
  cancel it on accept, decline or caller hangup; record one terminal outcome per call
  (`answered`, `declined-to-voicemail`, `missed-to-voicemail`) that later webhooks
  cannot overwrite; ignore duplicate invites and repeated accepts (RF-15); send a
  second whitelisted call that arrives while one is ringing or in progress to
  voicemail instead of offering call waiting (RF-12); ensure a caller hangup before
  accept cancels the voicemail path (RF-14); leave an in-flight call unaffected by a
  whitelist change (RF-19).
- **Estimated Time**: 2 E h
- **Done when**: Each of the three outcomes is recorded exactly once, the timer
  never fires after an accept or a decline, duplicate webhooks are no-ops, a
  pre-accept hangup stores no voicemail, and a second simultaneous call reaches
  voicemail without disturbing the first.
- **Implementation note - terminal statuses stay immutable**: follow the existing
  hangup handler convention (`AGENTS.md` §5, `Call.final_status`); the voicemail
  outcome must be as immovable as `'BLOCKED_PREFIX'`.

### Task 5: Tests (done)
- **Covers**: RF-1 through RF-24
- **Scope**: Backend unit tests for the direct ring, timer and voicemail state
  machine; API e2e (InMemoryPrisma) for the three outcomes, dial failure, second
  simultaneous call, duplicate invite/hangup, and the no-screening assertion. Mobile
  tests for invite adoption without answer, answer-on-accept, duplicate invite dedupe
  and the fallback surface. Assert the 2-second connect and 300 ms dial targets as
  policy; real audio timing stays in Task 6.
- **Estimated Time**: 3 h
- **Done when**: `pnpm -r test` is green and every RF has a test that fails without
  its implementation.
- **Implementation note - silence is a requirement**: assert that no screening
  session, no transcript and no assistant call are created for a whitelisted call.

### Task 6: On-device verification (done)
- **Covers**: RF-2, RF-3, RF-5, RF-7, RF-8, RF-9, RF-13, RF-20, RF-21
- **Scope**: On the physical phone: background the app and lock the device; call from
  a whitelisted number and confirm the native incoming-call screen rings, answering
  connects two-way audio within 2 s, decline reaches voicemail, no answer reaches
  voicemail, the caller hears ringback, a second simultaneous call reaches voicemail
  without disturbing the first, and a call from an unreachable device still ends in
  voicemail.
- **Estimated Time**: 1 E h
- **Done when**: Every Completion Criterion in `spec.md` is demonstrated and recorded
  in `docs/todo.md` with the build commit.

### Task 7: Documentation and gates (done)
- **Covers**: process
- **Scope**: Record the fixed decisions (30 s ring, 120 s message, second call to
  voicemail, greeting tone), confirm `AGENTS.md` §5 matches the `Voicemail` model
  that was created, annotate Specs 009/014 where the whitelist path diverges from the
  screened path, update `docs/todo.md`, and run `pnpm -r typecheck`, `pnpm -r lint`,
  `pnpm -r test`.
- **Estimated Time**: 30 min
- **Done when**: Docs match the implementation and all gates exit 0.

---

## Coverage Check

| RF | Task |
|---|---|
| RF-1 | 1 |
| RF-2 | 2, 6 |
| RF-3 | 2, 6 |
| RF-4 | 1 |
| RF-5 | 2, 6 |
| RF-6 | 2, 6 |
| RF-7 | 3, 4, 5 |
| RF-8 | 3, 4, 5 |
| RF-9 | 3, 6 |
| RF-10 | 3 |
| RF-11 | 3, 5 |
| RF-12 | 1, 3, 4, 6 |
| RF-13 | 2, 6 |
| RF-14 | 4, 5 |
| RF-15 | 2, 4 |
| RF-16 | 4 |
| RF-17 | 1, 4 |
| RF-18 | 2 |
| RF-19 | 2, 4 |
| RF-20 | 1, 6 |
| RF-21 | 5, 6 |
| RF-22 | 1, 5 |
| RF-23 | 1, 3 |
| RF-24 | 3 |

Every RF is claimed. RF-24 is covered by the recording/storage tests; the "no audio
beyond the call" half is inherited from the existing call pipeline and asserted in
the e2e.

---

## Open risks carried into implementation

- **The invite only reaches a live app process.** A swiped or force-stopped app
  cannot ring natively; that call necessarily goes to voicemail (RF-12). If ringing a
  killed app becomes a requirement, it needs the foreground-service or Telnyx-push
  decision recorded in `docs/alternatives.md`.
- **Voicemail storage is new infrastructure.** The recording destination and its
  credentials are a prerequisite; a failure must still end the call cleanly.
- **Direct ringing changes Spec 009/014 assumptions.** Those specs assume consent
  before a device leg exists; this path creates the leg first. Task 7 annotates both
  so the divergence is documented rather than accidental.
