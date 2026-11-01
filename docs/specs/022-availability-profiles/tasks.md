# Tasks: Spec 022 — Availability Profiles

Execution plan for the three profiles, their persistence and their effect on signalling.

RF numbers refer to `docs/specs/022-availability-profiles/spec.md`.

---

## Prerequisites (external and decisions)

- **Decisions taken**: three profiles only; AVAILABLE is today's behaviour; BUSY offers only a name match;
  STRICT sends unknown calls to the mailbox without the assistant; no synthetic-voice detection in STRICT;
  no voicemail push in BUSY or STRICT; the custom response applies only in AVAILABLE.
- A **migration** is required: rows holding `WORK`, `MEETING`, `REST` or `CUSTOM` become `AVAILABLE`, and
  the silence-filter columns disappear with the VAD pipeline.

---

## Task Dependency Graph

```
Task 1 (contract + migration) ──► Task 2 (profile service + endpoint) ──► Task 3 (signalling) ──► Task 4 (mobile) ──► Task 5 (tests) ──► Task 6 (docs + gates)
```

---

### Task 1: Contract, enum and migration

- **Covers**: RF-1, RF-17, RF-19
- **Scope**: Replace the five-value enum with `AVAILABLE`, `BUSY`, `STRICT`; map the deleted values on
  migration; drop `silence_filter_active` and `silence_filter_before`. Shared Spanish labels and the
  profile type.
- **Estimated Time**: 2 h
- **Done when**: No account holds a deleted value and both apps typecheck against one profile type.

### Task 2: Profile service and endpoint

- **Covers**: RF-10, RF-12, RF-18, RF-20
- **Scope**: Read and write the profile for the token subject; one indexed read for signalling; a
  `GET`/`PUT` pair behind the JWT guard.
- **Estimated Time**: 2 h
- **Done when**: The profile survives a restart, another account cannot read or change it, and the write is
  a single indexed row update.

### Task 3: Signalling

- **Covers**: RF-2, RF-3, RF-4, RF-5, RF-6, RF-7, RF-8, RF-9, RF-11, RF-14, RF-15, RF-21
- **Scope**: Apply the profile after the list and exception stages: STRICT hands the call to the mailbox
  without the assistant or detection; BUSY lets the assistant run and replaces the offer with the mailbox
  when the name does not match; whitelisted and blacklisted numbers keep their precedence. Suppress the
  voicemail push in BUSY and STRICT. Keep the exception snapshot returning to the profile.
- **Estimated Time**: 4 h
- **Done when**: A call in each profile behaves as the spec states, and an active exception overrides all
  three.

### Task 4: Mobile profile selector

- **Covers**: RF-1, RF-13, RF-17
- **Scope**: Replace the placeholder status screen with three selectable profiles and their consequences;
  persist locally, mirror to the backend and retry when offline.
- **Estimated Time**: 2–3 h
- **Done when**: The selection survives a restart and the screen reports a pending mirror.

### Task 5: Tests

- **Covers**: RF-1 through RF-21
- **Scope**: Shared labels; API unit/e2e for all three profiles, name-match gating, STRICT mailbox, push
  suppression, ownership and the exception interaction; mobile tests for the selector and the mirror.
- **Estimated Time**: 3 h
- **Done when**: `pnpm -r test` is green and each RF has a failing test without its implementation.

### Task 6: Documentation and gates

- **Covers**: process
- **Scope**: `AGENTS.md` §5/§6/§7, `docs/todo.md`, `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test`.
- **Estimated Time**: 30 min
- **Done when**: Docs match the implementation and all gates exit 0.

---

## Coverage Check

| RF | Task |
|---|---|
| RF-1 | 1, 4 |
| RF-2 | 3 |
| RF-3 | 3 |
| RF-4 | 3 |
| RF-5 | 3 |
| RF-6 | 3 |
| RF-7 | 3 |
| RF-8 | 3 |
| RF-9 | 3 |
| RF-10 | 2, 4 |
| RF-11 | 3 |
| RF-12 | 2, 4 |
| RF-13 | 4 |
| RF-14 | 3 |
| RF-15 | 3 |
| RF-16 | 3 |
| RF-17 | 1, 4 |
| RF-18 | 2 |
| RF-19 | 1, 2 |
| RF-20 | 2 |
| RF-21 | 3 |

Every RF is claimed.

---

## Open risks carried into implementation

- **BUSY is a promise the assistant cannot fully keep.** The name comparison is advisory and depends on
  transcription; a caller who mumbles a name will be treated as `UNKNOWN` and reach the mailbox.
- **STRICT removes the only conversational check.** The user learns who called only from the voicemail.

---

## Implementation Status (2026-10-30)

- Task 1: the enum is `AVAILABLE` / `BUSY` / `STRICT`; the migration maps the deleted values to
  `AVAILABLE` and drops the silence-filter columns; shared labels and the `AvailabilityProfile` type.
- Task 2: `AvailabilityProfileService` (one indexed read, fails open to `AVAILABLE`) behind
  `GET`/`PUT /filtering/profile`.
- Task 3: STRICT answers and hands the caller to the mailbox without the assistant or detection; BUSY
  withholds the offer unless the name matched and hands over after the reason window; voicemail pushes are
  suppressed in BUSY and STRICT; an active exception still overrides every profile.
- Task 4: the placeholder screen is replaced by the three-profile selector. The selection is written to
  `LOCAL_AVAILABILITY_PROFILE` first and mirrored, with a foreground retry
  (`retryPendingProfileMirror`).
- Task 5: shared, controller, service and e2e coverage (profile CRUD, isolation, validation, STRICT
  handoff).

Remaining: the profile is read by the backend at signalling, including the BUSY/STRICT decisions. The device
stores and mirrors it but does not evaluate it; a BUSY decision can only be made in the cloud because the
name comparison happens there.
