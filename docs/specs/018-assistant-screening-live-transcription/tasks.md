# Tasks: Spec 018  EAssistant Screening and Live Transcription

Execution plan for the virtual assistant that answers unknown calls, verifies the
recipient's name, always notifies the user after that comparison, streams a live
transcription of the reason, and lets the user accept or reject.

RF numbers refer to `docs/specs/018-assistant-screening-live-transcription/spec.md`.

---

## Prerequisites (external and decisions)

- **Decisions taken**:
  - The assistant runs **before** any user notification.
  - The assistant asks for the recipient's **first and last name** first, then compares the
    answer against the profile name.
  - The user is **always notified after the comparison**, whether the name matches or not
    (decision B).
  - A mismatch is an **advisory warning** on the decision screen, never an automatic
    rejection.
  - The reason question follows the comparison, and its transcription appears on the
    decision screen within 1.5 s at p95.
  - Accept transfers the call; Reject terminates it.
  - The transcript, the name-match result, and the assistant's prompt text are persisted with
    the call; the call audio is not.
  RF-2 through RF-4, RF-7, RF-8, RF-13, RF-14 and RF-18 record them.
- **TTS and STT are Telnyx Voice API features**, not external providers:
  - TTS: `POST /v2/calls/{call_control_id}/actions/speak`.
  - STT: `POST /v2/calls/{call_control_id}/actions/transcription_start` and
    `call.transcription` webhooks.
- **TTS model: Ultra** (`Telnyx.Ultra.<voice>`), the $0.000032/char tier. The chosen
  Spanish voice is `Telnyx.Ultra.ae823354-f9be-4aef-8543-f569644136b4`, stored as
  `TELNYX_TTS_VOICE` in `.env` / AWS Secrets Manager, never hard-coded. Ultra is documented
  for the Voice API `speak` command; the "REST only" limitation applies to the public TTS
  WebSocket, which this design does not use.
- **Language:** `es` for both TTS and transcription.
- **Name-answer window:** closes after **5 s of silence** with no new transcription fragment.
- **Phantom-silence timeout:** **10 s with no fragment at all after a TTS greeting ends**
  drops the call. It applies after both the name greeting and the reason greeting.
- A **physical Android device** for the live transcription check in Task 6.

---

## Task Dependency Graph

```
Task 1 (shared contract) ──► Task 4 (orchestration) ──► Task 5 (delivery + UI) ──► Task 6 (tests)
Task 2 (TTS via Telnyx)   ──━E       ▲
Task 3 (STT via Telnyx)   ───────────━E                                       └──► Task 7 (docs + gates)
```

Tasks 1, 2 and 3 are independent. Task 4 composes them; Task 5 consumes the contract they
produce.

---

### Task 1: Shared screening contract

- **Covers**: RF-3, RF-4, RF-7, RF-8, RF-9, RF-10, RF-19
- **Scope**: In `packages/shared`, add:
  - the screening transcript payload shape (fragment text, sequence, timestamp);
  - the name-match result shape (`MATCH | MISMATCH | UNKNOWN`);
  - the exact Spanish greeting constants:
    - name: `"Hola, ¿a quién quieres contactar?"`
    - reason:
      `"Gracias. Ahora dime, por favor, ¿cuál es el motivo de tu llamada? Tómate tu tiempo, te escucho."`
  - Spanish labels for Accept/Reject, the empty transcript, `Nombre verificado`, and
    `Nombre no verificado`.
  Extend the screening offer contract with an optional transcript channel identifier so both
  platforms read one shape.
- **Estimated Time**: 1 E h
- **Done when**: The contract is exported from `@moshimoshi/shared`, both apps typecheck
  against it, and neither app defines a second copy (AGENTS.md §2.7).

### Task 2: TTS greeting via Telnyx `speak` (Ultra)

- **Covers**: RF-2, RF-5, RF-18
- **Scope**: Add a `TtsPort` with `speak(callControlId, text): Promise<void>` and an adapter
  over Telnyx Call Control `POST /v2/calls/{call_control_id}/actions/speak` with:
  - `voice: TELNYX_TTS_VOICE` (`Telnyx.Ultra.ae823354-f9be-4aef-8543-f569644136b4`),
  - `language: "es"`,
  - `payload_type: "text"`.

  The name greeting is played first; the reason greeting is played only after the name
  comparison and notification. Wait for `call.speak.ended` before opening each answer window,
  so the assistant never transcribes its own prompt. Failure degrades to silence and never
  delays screening.
- **Estimated Time**: 2 E h
- **Done when**: The adapter is tested against recorded `speak` request/`call.speak.ended`
  fixtures; a timeout/4xx/5xx produces silence without throwing; the call is never blocked;
  the configured Ultra voice is used.

### Task 3: STT via Telnyx transcription

- **Covers**: RF-6, RF-7, RF-22
- **Scope**: Add an `SttPort` that drives Telnyx Call Control:
  - `POST /v2/calls/{call_control_id}/actions/transcription_start` with
    `transcription_tracks: "inbound"`, `transcription_engine_config.language: "es"`, and
    `interim_results: true`;
  - consume `call.transcription` webhooks (`transcript`, `confidence`, `is_final`), emitting
    fragments in order and ignoring empty ones;
  - `POST .../actions/transcription_stop` on Reject, caller hangup, or transfer.

  At most one session per call, spanning the name answer and the reason answer. A failure
  closes the stream without throwing.
- **Estimated Time**: 3 h
- **Done when**: The adapter is tested against recorded `call.transcription` fixtures
  (interim, final, empty); a dropped stream closes cleanly; one session per call is enforced;
  only the inbound track is transcribed.

### Task 4: Orchestration and persistence

- **Covers**: RF-1, RF-3, RF-4, RF-5, RF-6, RF-11, RF-15, RF-16, RF-18, RF-18a, RF-18b, RF-21
- **Scope**: Own the webhook-driven screening sequence:
  1. Answer the call on the user's behalf.
  2. Start inbound transcription (Task 3).
  3. Play the name greeting (Task 2).
  4. On `call.speak.ended`, open the name-answer window.
  5. End the window after **5 s with no new fragment**.
  6. Compare the transcription against the recipient's profile name and record
     `MATCH | MISMATCH | UNKNOWN`.
  7. **Notify the user regardless of the comparison result** (decision B).
  8. Play the reason greeting.
  9. Use the same **5 s / 10 s** rules for the reason answer and forward fragments to the
     decision screen.

  After either greeting ends, **10 s with no fragment at all** is phantom silence: drop the
  call and record the terminal status. Skip the whole sequence for whitelisted, blacklisted,
  and prefix-blocked numbers (RF-11). Persist the prompt text, the name-match result, and the
  full transcript with the call through a `Screening` model (1:1 with `Call`), on every
  fragment and when the screening ends. The call audio is never stored (RF-18, RF-18a). The
  1.5 s budget caps fragment delivery, never screening itself.
- **Estimated Time**: 4-5 h
- **Done when**: A screening-bound call produces both greetings, a live reason transcript, and
  a name-match result; the user is notified even on a mismatch or an unrecognised name; a
  silent caller is dropped after 10 s without blocking screening; listed and prefix-blocked
  calls produce nothing.

### Task 5: Delivery to the device and the screening surface

- **Covers**: RF-7, RF-8, RF-9, RF-10, RF-12, RF-13, RF-14, RF-17, RF-19, RF-20, RF-23
- **Scope**: Include the transcript fragment and the name-match result in the realtime offer
  frame and the FCM offer payload. The decision screen appears **after the name comparison
  notification**, shows the match result, and appends the reason transcript progressively.
  A mismatch renders as `Nombre no verificado`, never as a rejection. Accept disconnects the
  assistant and transfers the call; Reject terminates it. Keep the panel optional so an offer
  without transcript still renders.
- **Estimated Time**: 3 E h
- **Done when**: The panel shows fragments within 1.5 s at p95, the name result renders as
  verified or unverified, Accept transfers to two-way audio, Reject terminates, and the
  transcription and name-match result never influence routing beyond Accept/Reject (RF-20).

### Task 6: Tests

- **Covers**: RF-1 through RF-23
- **Scope**: Shared contract tests; Telnyx `speak` and `call.transcription` fixtures
  (started/ended, interim, final, empty, provider error). API unit and e2e tests proving:
  - the assistant runs before notification;
  - notification is sent on match, mismatch, and unknown;
  - the 5 s silence window closes the name window;
  - 10 s with no speech after either greeting drops the call;
  - no assistant for listed or prefix-blocked calls;
  - one inbound transcription session per call;
  - graceful degradation;
  - Accept/Reject outcomes.

  Mobile tests for the progressive render, the verified/unverified label, and the 1.5 s
  budget asserted as policy.
- **Estimated Time**: 3 E h
- **Done when**: `pnpm -r test` is green and each RF has a test that fails without its
  implementation.

### Task 7: Documentation and gates

- **Covers**: process
- **Scope**: Record decision B (always notify; mismatch is advisory), the Telnyx TTS/STT
  integration, the Ultra Spanish voice / `TELNYX_TTS_VOICE`, the 5 s silence window, the
  10 s phantom-silence drop, and the 1.5 s budget in `docs/todo.md`. Confirm `AGENTS.md` §5
  matches any new columns. Annotate Specs 009/014 where the assistant path diverges from the
  screened path. Run `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test`.
- **Estimated Time**: 30 min
- **Done when**: Docs match the implementation and all gates exit 0.

---

## Coverage Check

| RF | Task |
|---|---|
| RF-1 | 4 |
| RF-2 | 2, 4 |
| RF-3 | 1, 4 |
| RF-4 | 1, 4, 5 |
| RF-5 | 2, 4 |
| RF-6 | 3, 4 |
| RF-7 | 1, 3, 4, 5 |
| RF-8 | 1, 5 |
| RF-9 | 1, 5 |
| RF-10 | 1, 5 |
| RF-11 | 4 |
| RF-12 | 5 |
| RF-13 | 5 |
| RF-14 | 5 |
| RF-15 | 4 |
| RF-16 | 4 |
| RF-17 | 5 |
| RF-18 | 2, 4 |
| RF-19 | 1, 5 |
| RF-20 | 5 |
| RF-21 | 4 |
| RF-22 | 3, 4 |
| RF-23 | 5 |

Every RF is claimed.

---

## Open risks carried into implementation

- **Ultra voice addressing.** Ultra voices are addressed by UUID, so
  `Telnyx.Ultra.ae823354-f9be-4aef-8543-f569644136b4` must stay in configuration; a
  deprecated UUID remains usable but receives no upgrades.
- **Provider latency.** The 1.5 s p95 depends on the Telnyx transcription tail latency; the
  bounded timeout is the mitigation and fragments may arrive late-but-correct.
- **Name recognition accuracy.** The STT may misrecognise the name; the result is advisory
  only, but a poor transcription could mislead the user if presented too strongly.
- **Silence thresholds.** A 5 s pause mid-name truncates the answer and a 10 s silence drops
  the call; both values may need tuning after the on-device check.
- **Notification before the reason.** Because the user is notified right after the name
  comparison, the decision screen may open while the reason question is still being asked.
  The UI must handle an initially empty transcript.
- **Audio streaming cost.** Every screening-bound call now streams call audio; a rise in
  screened calls is a billing change.

---

## Implementation Status (2026-10-26)

- Task 1: shared contract in `packages/shared/src/screening/assistant-screening.ts`;
  greetings, name-match labels and the transcript frame shape exported.
- Task 2: `TelnyxCallControlService.speak` with the configured Ultra voice and
  `language: es`.
- Task 3: `transcription_start` / `transcription_stop` with inbound-only
  tracking and `call.transcription` parsing.
- Task 4: `AssistantScreeningService` sequences answer �E��E� name greeting �E��E�
  comparison �E��E� always-notify �E��E� reason greeting, with the 5 s silence window and
  the 10 s phantom-silence drop. Gated by `ASSISTANT_SCREENING_ENABLED`.
- Task 5: name-match and transcript are sent over the realtime channel and
  rendered on `TakeoverOfferScreen`; the decision screen shows the reason
  transcript progressively.
- Task 6: shared contract tests, `AssistantScreeningService` tests, parser
  tests for `call.speak.ended` / `call.transcription`, and webhook wiring.
- Task 7: `TELNYX_TTS_VOICE` and `ASSISTANT_SCREENING_ENABLED` documented in
  `.env.example`; gates green (shared 101, API 742, mobile 424).
- RF-18 persistence: `Screening` model (1:1 with `Call`, `tts_user_response`, `full_transcript`, `name_match`) added with migration `20261027000000_add_screening`; the assistant upserts it on every fragment and flushes on name comparison, hangup and phantom silence.
- Live TTS/STT verified on real calls (2026-11-04): both prompts are spoken, `call.transcription`
  delivers fragments, and the name match and reason transcript reach the screening surface. The 1.5 s
  render budget has not been measured on a device.

- Specs 005/006 superseded (2026-10-29): the assistant is now unconditional (the ASSISTANT_SCREENING_ENABLED gate is gone) and the offer additionally carries the carrier's deepfake verdict once it arrives. The 1.5 s transcript budget, the 5 s answer window and the 10 s phantom window are unchanged - the last two are now the only silence handling in the system.
