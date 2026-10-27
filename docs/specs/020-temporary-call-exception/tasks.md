# Tasks: Spec 020 — Temporary “Expecting a Call” Exception

Execution plan for the temporary exception window, its two relaxation modes and the hybrid
device/backend ownership.

RF numbers refer to `docs/specs/020-temporary-call-exception/spec.md`.

---

## Prerequisites (external and decisions)

- **Decisions taken**: durations 15/30/60 minutes; the user chooses **direct ring** or **basic
  screening** at activation; blacklist still rejects; blocked prefixes are bypassed; expiry and
  cancel notify the user; the device owns the UI/timer and mirrors the window to the backend.
  RF-1, RF-2, RF-5, RF-6, RF-8 and RF-12 record them.
- A **physical Android device** for the timer and notification check.

---

## Task Dependency Graph

```
Task 1 (shared contract) ──► Task 3 (backend mirror + routing) ──► Task 5 (tests) ──► Task 6 (docs + gates)
Task 2 (device timer + UI) ──┘
```

Tasks 1 and 2 can start together; Task 3 consumes both.

---

### Task 1: Shared exception contract

- **Covers**: RF-1, RF-2, RF-7, RF-13, RF-17
- **Scope**: In `packages/shared`, add the exception mode (`DIRECT_RING`, `BASIC_SCREENING`), the
  allowed durations, the active-window shape (mode, expiresAt) and the Spanish labels for the mode
  choice, the remaining time, the cancel action and the expiry notice.
- **Estimated Time**: 1 h
- **Done when**: Both apps typecheck against the contract and neither defines a second copy.

### Task 2: Device timer, local persistence and UI

- **Covers**: RF-1, RF-2, RF-8, RF-9, RF-11, RF-13, RF-15, RF-16, RF-17
- **Scope**: Add the activation screen with the three durations and the two modes; persist the
  active window locally with its expiry timestamp; show the remaining time and the cancel action;
  enforce the window in the local engine using the device clock; retry the backend mirror when
  offline.
- **Estimated Time**: 3–4 h
- **Done when**: The user can start/cancel a window offline, the countdown is correct, the local
  engine relaxes per mode, and the mirror retries.

### Task 3: Backend mirror and signalling relaxation

- **Covers**: RF-3, RF-4, RF-5, RF-6, RF-7, RF-8, RF-10, RF-12, RF-14, RF-18, RF-19, RF-20
- **Scope**: Add the authenticated endpoint the device uses to record/cancel the window. During the
  window, signalling bypasses the assistant and blocked prefixes for unknown numbers in
  `DIRECT_RING`, runs non-blocking screening in `BASIC_SCREENING`, and still rejects blacklisted
  numbers. At expiry, restore the previous configuration. Do not alter calls already in progress.
- **Estimated Time**: 4 h
- **Done when**: Cloud routing follows the mirrored mode, blacklist still rejects, expiry restores
  the prior configuration, and the 300 ms filter budget is unchanged.

### Task 4: Expiry and cancellation notice

- **Covers**: RF-10, RF-11, RF-12, RF-14
- **Scope**: Send a local notification/banner when the window expires or is cancelled, stating that
  normal filtering is back. Do not notify for calls in progress.
- **Estimated Time**: 1–2 h
- **Done when**: Both paths notify once, and a manual cancel produces the same message as expiry.

### Task 5: Tests

- **Covers**: RF-1 through RF-20
- **Scope**: Shared contract tests; API unit/e2e for both modes, blacklist precedence, prefix
  bypass, expiry restore and in-progress calls; mobile tests for the timer, offline activation,
  cancel, countdown and notice.
- **Estimated Time**: 3 h
- **Done when**: `pnpm -r test` is green and each RF has a test that fails without its
  implementation.

### Task 6: Documentation and gates

- **Covers**: process
- **Scope**: Amend `AGENTS.md` §7 to describe the hybrid ownership (device timer + local mirror,
  backend record for cloud routing), record the decisions in `docs/todo.md`, annotate Specs 007/015
  where prefix and list precedence interact with the exception, and run `pnpm -r typecheck`,
  `pnpm -r lint`, `pnpm -r test`.
- **Estimated Time**: 30 min
- **Done when**: Docs match the implementation and all gates exit 0.

---

## Coverage Check

| RF | Task |
|---|---|
| RF-1 | 1, 2 |
| RF-2 | 1, 2 |
| RF-3 | 3 |
| RF-4 | 3 |
| RF-5 | 3 |
| RF-6 | 3 |
| RF-7 | 1, 3 |
| RF-8 | 1, 2, 3 |
| RF-9 | 2 |
| RF-10 | 3, 4 |
| RF-11 | 2, 4 |
| RF-12 | 4 |
| RF-13 | 1, 2 |
| RF-14 | 3, 4 |
| RF-15 | 2 |
| RF-16 | 2, 3 |
| RF-17 | 1, 2 |
| RF-18 | 3 |
| RF-19 | 3 |
| RF-20 | 3 |

Every RF is claimed.

---

## Open risks carried into implementation

- **Hybrid drift.** The device timer and the backend record can disagree if the mirror fails; the
  device remains authoritative locally and the status screen must say when cloud relaxation is not
  active.
- **Direct ring volume.** During `DIRECT_RING` an unknown number reaches the device without the
  assistant; the user chose that exposure, but the window is capped at 60 minutes.
- **Prefix precedence.** The exception bypasses blocked prefixes but not the blacklist; the two
  rules must be evaluated in that order to keep RF-5 and RF-6 consistent.
