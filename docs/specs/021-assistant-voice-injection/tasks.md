# Tasks: Spec 021 — Assistant Voice Injection During Screening

Execution plan for the quick replies, the free-text field and the interruption of the assistant's speech.

RF numbers refer to `docs/specs/021-assistant-voice-injection/spec.md`.

---

## Prerequisites (external and decisions)

- **Decisions taken**: interruption is immediate; "Llame más tarde" is terminal (speaks, then mailbox) and
  every other reply is informational (speaks, then repeats the interrupted question); free text is capped
  at 100 characters; the phrase is never persisted.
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

- **Covers**: RF-3, RF-4, RF-5, RF-6, RF-7, RF-9, RF-10, RF-11, RF-13, RF-14, RF-16, RF-17, RF-19, RF-21
- **Scope**: An authenticated route keyed by the call id that accepts a quick-reply id or free text. The
  service verifies ownership and that the call is in screening, stops the current utterance, synthesizes in
  Spanish, and remembers whether the phrase is terminal. On `call.speak.ended`: terminal → mailbox,
  informational → repeat the interrupted question. A repeated submission replaces the pending phrase.
- **Estimated Time**: 4 h
- **Done when**: The phrase is heard within 1 s, the interrupted question is repeated afterwards, and
  "Llame más tarde" ends in the mailbox.

### Task 3: Mobile controls

- **Covers**: RF-1, RF-2, RF-15, RF-18
- **Scope**: Quick-reply buttons and a text field on the screening screen, hidden for direct-ring calls.
  Show the submitted phrase as sent and disable the controls when the call is no longer in screening.
- **Estimated Time**: 2–3 h
- **Done when**: The controls appear only during screening and reflect what was sent.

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

Every RF is claimed.

---

## Open risks carried into implementation

- **Interruption fidelity.** Stopping a synthesis mid-word depends on the carrier accepting a stop while
  `speak` is playing; a rejected stop degrades to two overlapping utterances, which RF-6's repeat makes
  audible.
- **Free text is user-authored.** It may contain names or numbers; nothing is stored, and the spec forbids
  adding it to the transcript.

---

## Implementation Status (2026-10-30)

- Task 1: `QUICK_REPLIES` (two replies, `call_later` terminal), `SPEECH_MAX_LENGTH = 100` and
  `sanitizeSpeechText` live in `packages/shared/src/call/screening-speech.ts`.
- Task 2: `POST /calls/:callControlId/speak` with ownership and "still screening" checks.
  `ScreeningSpeechService` remembers the pending phrase and resolves it on `call.speak.ended`: a terminal
  reply hands the call to the mailbox, an informational one makes the assistant repeat the interrupted
  question. Interruption and speech are **one** `speak` command with `stop: 'all'`, so exactly one
  `call.speak.ended` is emitted — a separate `playback_stop` would have produced two.
- Task 3: quick replies, the text field and sent/error feedback on the screening surface, hidden for
  direct-ring calls.
- Task 4: shared catalogue and sanitizer tests; service tests (ownership, non-screening, sanitization,
  terminal, informational, refused synthesis); screen tests.
- Task 5: gates green.

Remaining: the interruption relies on `speak.stop` and is unverified on a live call.
