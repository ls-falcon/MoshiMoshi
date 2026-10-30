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

---

## Implementation Status (2026-10-27)

- Task 1: shared contract in `packages/shared/src/exception/temporary-exception.ts` — the two
  modes, the closed duration set, the window/status shapes, the Spanish labels and the helpers.
  The timestamp, not a boolean, decides whether a window is still active, on both sides.
- Task 2: `LOCAL_FILTER_EXCEPTION` added to the device schema (one row, indexed by expiry),
  `local-exception.ts` reads/writes it against the device clock, and
  `local-call-decision.ts` composes the window with the rules that already existed in the order
  the spec fixes: whitelist, blacklist, exception, prefix. `TemporaryExceptionScreen` offers both
  modes and the three durations, renders the countdown from the stored expiry, cancels, and
  detects expiry with no network at all.
- Task 3: `FilteringConfig` (plus `FilteringProfileStatus` and `TemporaryExceptionMode`) added
  with migration `20261027020000_add_filtering_config`; `TemporaryExceptionService` owns
  activate/cancel/status/restore; `GET|POST|DELETE /filtering/exception` are token-scoped. At
  signalling the window is read once (indexed, fails open) before the prefix filter: `DIRECT_RING`
  answers and plays ringback without the assistant, `BASIC_SCREENING` runs the assistant when it
  is enabled and otherwise rings directly (the only path that keeps "never block"), and both
  bypass blocked prefixes. The blacklist and whitelist stages are untouched, so their precedence
  is unchanged.
- Task 4: cancel and expiry both surface `exceptionEndNotice`, once each. The notice is a local
  `Alert`, which needs no push permission and works offline.
- Task 5: shared contract tests, service tests (snapshot, renewal without destroying the snapshot,
  expiry/restore idempotence, fail-open lookup), controller-level and e2e coverage of both modes,
  prefix bypass, blacklist precedence, ownership and the stale-flag read, and mobile tests for the
  local decision, the mirror (including the offline retry that sends the device expiry) and the
  screen.
- Task 6: `AGENTS.md` §5 and §7 updated to the implemented field set and service name;
  `docs/todo.md` records the feature and what is still unverified.

Gates at the time of writing: shared 111, API 761, API e2e 154, mobile 463; `pnpm -r typecheck`
and `pnpm -r lint` clean.

Remaining:
- **Direct ring is presentation-only on the device today.** The coordinator now reads the local window
  when an offer arrives and, for `DIRECT_RING`, presents it as a plain incoming call with no name
  match and no transcript (`directRing` on the payload). What is still missing is the cloud dialling
  the device leg at all for an allowed or direct-ring call, which is Spec 017 Task 1 — its tasks file
  records it as done, but no code calls `dialSipEndpoint` outside the answered-offer path, so today
  those calls play ringback and never ring the phone.
- **The exception is not consulted by the native interception path** (a call arriving on the SIM).
  `local-call-decision.ts` is the function that path will use, and it is tested, but nothing calls it
  yet.
- **The mirror can lag by one retry.** A window activated offline reaches the cloud on the next
  foreground retry; until then the screen says cloud relaxation is pending (RF-15).
- **A local snapshot of `profile_status` is not captured yet**: the device has no profile state to
  snapshot beyond the defaults, so the local restore is a delete and the backend remains the
  authority for the profile itself.
- The 60-second restore job and the whole flow are unverified on a real device and account.

- Specs 005/006 superseded (2026-10-29): BASIC_SCREENING now always runs the assistant, so the 'assistant disabled, ring directly' fallback is deleted - there is no acoustic path left to fall back to. DIRECT_RING is unchanged.
