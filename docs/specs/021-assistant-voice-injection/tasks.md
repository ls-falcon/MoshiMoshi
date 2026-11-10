# Tasks: Spec 021 — Assistant Voice Injection During Screening

Execution plan for the quick replies, the free-text field and the interruption of the assistant's speech.

RF numbers refer to `docs/specs/021-assistant-voice-injection/spec.md`.

---

## Prerequisites (external and decisions)

- **Decisions taken**: interruption is immediate; "Llame más tarde" is terminal (speaks, then mailbox) and
  every other reply is informational (speaks, then keeps the answer window open — the interrupted question is
  **not** repeated); free text is capped at 100 characters; the phrase is never persisted.
- A **physical device** to hear the interruption on a real call.

---

## Task Dependency Graph

```
Task 1 (shared catalogue) ──► Task 2 (injection endpoint) ──► Task 3 (mobile controls) ──► Task 4 (tests)
                                                                      └──► Task 5 (docs + gates)
```

---

### Task 1: Shared catalogue and limits

- **Covers**: RF-2, RF-8, RF-12, RF-18
- **Scope**: In `packages/shared`, the two quick replies with their `terminal` flag, the 100-character cap,
  a sanitizer (trim, collapse whitespace, strip control characters) and the Spanish labels.
- **Estimated Time**: 1 h
- **Done when**: Both apps read the catalogue from one place and the sanitizer is unit-tested.

### Task 2: Injection endpoint and interruption

- **Covers**: RF-3, RF-4, RF-5, RF-6, RF-7, RF-9, RF-10, RF-11, RF-13, RF-14, RF-16, RF-17, RF-19, RF-21,
  RF-22, RF-23, RF-24, RF-25
- **Scope**: An authenticated route keyed by the call id that accepts a quick-reply id or free text. The
  service verifies ownership, that the call is in screening and that the reason stage is active, stops the
  current utterance, synthesizes in Spanish, and remembers whether the phrase is terminal. On
  `call.speak.ended`: terminal → mailbox; informational → nothing else is spoken (RF-6), and the reason window
  is opened when the phrase had interrupted the question (RF-23). A submission while a previous phrase awaits
  the caller's reply is refused (RF-9, RF-24), except when live transcription is unavailable (RF-25).
- **Estimated Time**: 4 h
- **Done when**: The phrase is heard within 1 s, the question is **not** repeated, the answer window stays
  open, a second submission is refused until the caller replies, and "Llame más tarde" ends in the mailbox.

### Task 3: Mobile controls

- **Covers**: RF-1, RF-2, RF-15, RF-18, RF-22, RF-24
- **Scope**: Quick-reply buttons and a text field on the screening screen, hidden for direct-ring calls and
  until the name stage is over. Show the submitted phrase as sent, disable the controls while waiting for the
  caller's reply, and disable them when the call is no longer in screening.
- **Estimated Time**: 2–3 h
- **Done when**: The controls appear only during the reason stage, reflect what was sent, and re-enable only
  after the caller's reply.

### Task 4: Tests

- **Covers**: RF-1 through RF-21
- **Scope**: Shared catalogue and sanitizer; API unit/e2e for validation, ownership, non-screening refusal,
  interruption, terminal and informational flows; mobile tests for the controls and the sent phrase.
- **Estimated Time**: 3 h
- **Done when**: `pnpm -r test` is green and each RF has a failing test without its implementation.

### Task 5: Documentation and gates

- **Covers**: process
- **Scope**: Record the decisions in `docs/todo.md`, annotate Spec 018 where the script resumes, run
  `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test`.
- **Estimated Time**: 30 min
- **Done when**: Docs match the implementation and all gates exit 0.

---

## Coverage Check

| RF | Task |
|---|---|
| RF-1 | 3 |
| RF-2 | 1, 3 |
| RF-3 | 2 |
| RF-4 | 2 |
| RF-5 | 2 |
| RF-6 | 2 |
| RF-7 | 2 |
| RF-8 | 1, 2 |
| RF-9 | 2 |
| RF-10 | 2 |
| RF-11 | 1, 2 |
| RF-12 | 1, 2 |
| RF-13 | 2 |
| RF-14 | 2 |
| RF-15 | 3 |
| RF-16 | 2 |
| RF-17 | 2 |
| RF-18 | 1, 3 |
| RF-19 | 2 |
| RF-20 | 2 |
| RF-21 | 2 |
| RF-22 | 2, 3 |
| RF-23 | 2 |
| RF-24 | 2, 3 |
| RF-25 | 2 |

Every RF is claimed.

---

## Open risks carried into implementation

- **Interruption fidelity.** Stopping a synthesis mid-word depends on the carrier accepting a stop while
  `speak` is playing; a rejected stop degrades to two overlapping utterances.
- **Event correlation.** Telnyx has no per-utterance id in `call.speak.started` / `call.speak.ended`, and
  states that webhooks may be delivered out of order, duplicated or simultaneously. If the carrier emits
  `call.speak.ended` for an interrupted utterance, that event can be read as the end of the phrase that
  replaced it. Phase 1 (below) records the `client_state` token on every speak to settle this empirically
  before any handler branches on it.
- **Free text is user-authored.** It may contain names or numbers; nothing is stored, and the spec forbids
  adding it to the transcript.

---

## Implementation Status (2026-10-30)

- Task 1: `QUICK_REPLIES` (two replies, `call_later` terminal), `SPEECH_MAX_LENGTH = 100` and
  `sanitizeSpeechText` live in `packages/shared/src/call/screening-speech.ts`.
- Task 2: `POST /calls/:callControlId/speak` with ownership and "still screening" checks.
  `ScreeningSpeechService` remembers the pending phrase and resolves it on `call.speak.ended`: a terminal
  reply hands the call to the mailbox, an informational one re-spoke the interrupted question (superseded by
  the RF-6 revision below). Interruption and speech are **one** `speak` command with `stop: 'all'`, so exactly
  one `call.speak.ended` is emitted — a separate `playback_stop` would have produced two.
- Task 3: quick replies, the text field and sent/error feedback on the screening surface, hidden for
  direct-ring calls.
- Task 4: shared catalogue and sanitizer tests; service tests (ownership, non-screening, sanitization,
  terminal, informational, refused synthesis); screen tests.
- Task 5: gates green.

Remaining: the interruption relies on `speak.stop` and is unverified on a live call.

---

## Revision (2026-11-03)

- **RF-6** no longer asks for a repeat: after an informational phrase the caller keeps the floor. **RF-9**
  refuses a second submission until the caller replies, **RF-22** restricts submissions to the reason stage,
  **RF-23** keeps the reason window open without speaking, **RF-24** defines when the reply is complete, and
  **RF-25** skips the wait when live transcription is unavailable.
- **Behaviour implemented (2026-11-04).** `ScreeningSpeechService` no longer repeats the question: it asks the
  assistant for the injection gate, opens the reason window when the phrase supersedes it, and marks the phrase
  end so the next submission waits for the caller's reply. The assistant refuses during the name stage
  (`name_stage`) and while a reply is pending (`awaiting_reply`), both mapped to 409 by the controller. The
  screening surface hides the controls until `offer.nameMatch` exists and disables them until the transcript
  changes.
- **Phase 1 of the correlation fix is in the tree.** Every `speak` now carries a `client_state` token
  (`{k: 'prompt' | 'inject' | 'greeting' | 'apology'}`) and the webhook logs it next to the event id and
  status. Nothing branches on it.
- **Phase 2 decided from a live call (2026-11-04).** An interrupted question reports its own
  `call.speak.ended` about a second after the interruption, stamped with the **newest** `client_state` (the inject token), 
  so the token cannot tell it from the phrase's own end. The events are distinct (different
  `id` and `occurred_at`), not retried deliveries. The discriminator is therefore the count: `beginInjection`
  records whether the phrase interrupted a question still playing, and the first `speak.ended` after that is
  the cancelled question. `seenEventIds` keeps a retried delivery from being counted twice, and a timer
  opens the gate if the phrase's event never arrives.
