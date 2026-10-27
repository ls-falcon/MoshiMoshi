# Tasks: Spec 019 — Smart Voicemail, Local Audio and Notification

Execution plan for the mailbox handoff, transcription, local download, cloud deletion and
notification.

RF numbers refer to `docs/specs/019-smart-voicemail/spec.md`.

---

## Prerequisites (external and decisions)

- **Decisions taken**: three screening actions; timeout goes to voicemail; audio retained on the
  phone until deleted; deleting the audio deletes the transcript; a failed download keeps the cloud
  copy and shows a retry. RF-1 through RF-4, RF-15, RF-16 and RF-11 record them.
- **Telnyx recording and transcription enabled** on the account, with the recording storage
  credentials in `.env` / AWS Secrets Manager.
- A **physical Android device** for the local file and player check.

---

## Task Dependency Graph

```
Task 1 (shared contract) ──► Task 4 (download + cloud delete) ──► Task 5 (inbox + player + push) ──► Task 6 (tests)
Task 2 (mailbox + recording) ──► Task 3 (transcript + storage) ──┘                                  └──► Task 7 (docs + gates)
```

Tasks 1 and 2 can start together; Task 4 needs both.

---

### Task 1: Shared voicemail contract

- **Covers**: RF-1, RF-8, RF-12, RF-14, RF-19
- **Scope**: In `packages/shared`, add the voicemail status values (`PENDING_DOWNLOAD`,
  `AVAILABLE`, `DELETED`), the transcript summary shape, the push payload shape and the Spanish
  labels for the inbox, the player, the pending state and the notification.
- **Estimated Time**: 1–2 h
- **Done when**: Both apps typecheck against the contract and neither defines a second copy.

### Task 2: Mailbox handoff and carrier recording

- **Covers**: RF-3, RF-4, RF-5, RF-7, RF-21
- **Scope**: Add the **Send to voicemail** action to the screening surface and route it, plus the
  screening timeout, to the existing voicemail handoff. Play the tone, start the carrier recording
  and transcription, stop at caller hangup or 120 s, and record the duration and caller number.
- **Estimated Time**: 3–4 h
- **Done when**: Reject hangs up; Send to voicemail and timeout produce a stored recording and
  duration; no assistant prompt runs for a mailbox call.

### Task 3: Transcript storage and recording retrieval

- **Covers**: RF-8, RF-9, RF-13, RF-17, RF-18, RF-22
- **Scope**: Persist the transcript in the `Voicemail` row against the call, expose an authenticated
  retrieval endpoint for the owner, and keep the recording URL server-side. Do not route on the
  transcript.
- **Estimated Time**: 2–3 h
- **Done when**: The transcript is stored, only the owner can read it, and the recording URL is
  available to the owner's device.

### Task 4: Device download and cloud deletion

- **Covers**: RF-10, RF-11, RF-15, RF-16, RF-20, RF-23
- **Scope**: Download the audio through the authenticated endpoint into the app's local filesystem,
  mark it local, then call the backend to delete the cloud copy. On failure, keep the cloud copy and
  expose a pending state with retry. Deleting a voicemail deletes the local file and its transcript.
- **Estimated Time**: 3–4 h
- **Done when**: A successful download deletes the cloud copy within 60 s; a failed download keeps
  it; deleting the message removes audio and transcript; an offline retry works.

### Task 5: Inbox, player and notification

- **Covers**: RF-12, RF-13, RF-14, RF-16, RF-19
- **Scope**: Add the voicemail inbox (caller, time, excerpt, played state) and the player screen.
  Send one push when transcript and local download are confirmed; tapping it opens the player for
  that message. Deleting from the inbox deletes the local audio and transcript.
- **Estimated Time**: 3–4 h
- **Done when**: The inbox lists messages, the push opens the right player, playback uses the local
  file, and deletion removes both artifacts.

### Task 6: Tests

- **Covers**: RF-1 through RF-23
- **Scope**: Shared contract tests; API unit/e2e for the three actions, timeout-to-voicemail,
  transcript storage, download confirmation and cloud delete, failed download, and owner-only
  access. Mobile tests for the inbox, the player, the pending state and deletion.
- **Estimated Time**: 3 h
- **Done when**: `pnpm -r test` is green and each RF has a test that fails without its
  implementation.

### Task 7: Documentation and gates

- **Covers**: process
- **Scope**: Record the decisions in `docs/todo.md`, confirm `AGENTS.md` §5 matches the `Voicemail`
  fields, annotate Spec 017 where the mailbox path is reused, and run `pnpm -r typecheck`,
  `pnpm -r lint`, `pnpm -r test`.
- **Estimated Time**: 30 min
- **Done when**: Docs match the implementation and all gates exit 0.

---

## Coverage Check

| RF | Task |
|---|---|
| RF-1 | 1, 2, 5 |
| RF-2 | 2 |
| RF-3 | 2 |
| RF-4 | 2 |
| RF-5 | 2 |
| RF-6 | 2, 3 |
| RF-7 | 2 |
| RF-8 | 1, 3 |
| RF-9 | 3 |
| RF-10 | 4 |
| RF-11 | 4 |
| RF-12 | 1, 5 |
| RF-13 | 3, 5 |
| RF-14 | 1, 5 |
| RF-15 | 4 |
| RF-16 | 4 |
| RF-17 | 3 |
| RF-18 | 3 |
| RF-19 | 1, 5 |
| RF-20 | 4 |
| RF-21 | 2 |
| RF-22 | 3 |
| RF-23 | 4 |

Every RF is claimed.

---

## Open risks carried into implementation

- **Carrier recording availability.** The cloud copy is deleted only after the device confirms the
  download; a provider that never exposes the recording turns every message into a pending one.
- **Local storage growth.** Audio stays until the user deletes it; the inbox must surface size and a
  clear delete action.
- **Transcript lag.** A late fragment updates the stored transcript but must not send a second push.
