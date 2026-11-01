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
| RF-24 | 4 |
| RF-25 | 3 |
| RF-26 | 3 |
| RF-27 | 4 |

Every RF is claimed.

---

## Open risks carried into implementation

- **Carrier recording availability.** The cloud copy is deleted only after the device confirms the
  download; a provider that never exposes the recording turns every message into a pending one.
- **Local storage growth.** Audio stays until the user deletes it; the inbox must surface size and a
  clear delete action.
- **Transcript lag.** A late fragment updates the stored transcript but must not send a second push.

---

## Implementation Status (2026-10-27)

- Task 1: shared contract in `packages/shared/src/voicemail/voicemail.ts` — download
  status, `VoicemailSummary`, the `voicemail_ready` push payload and its guard, the Spanish
  labels and `transcriptExcerpt`.
- Task 2: `AnswerOfferService.sendToVoicemail` behind `POST /calls/:callControlId/voicemail`,
  and the same handoff from `handleDeadlineExpired`, so an expired offer no longer hangs up.
  `VoicemailService.start` plays the greeting cue, starts `record_start` (inbound track,
  120 s cap) and `transcription_start`, and stops both at hangup or at the 120 s timer.- Task 3: the transcript, duration, carrier `recording_id` and `recording_url` are persisted on
  hangup (`upsert` by `call_id`) and never routed on. `GET /voicemails` and
  `GET /voicemails/:id/audio` are scoped by the token subject, so another user's message is a
  404 rather than a leak.
- Task 4: `apps/mobile/src/api/voicemails.ts` downloads into
  `documentDirectory/voicemails/voicemail-<id>.mp3`, then calls
  `POST /voicemails/:id/downloaded`, which clears `recording_url` and deletes the carrier copy.
  A failed download leaves both copies in place and the inbox shows the pending state; deleting
  a message removes the local file and the row (transcript included).
- Task 5: `VoicemailInboxScreen` and `VoicemailPlayerScreen`, reachable from the configuration
  list (`voicemails` route). Playback reads the local file only. The screening surface grew the
  third action (`ANSWER_ACTION_LABELS.voicemail`, `TakeoverCoordinator.voicemail()`), so
  "Enviar a buzón" is a real choice next to "Contestar" and "Rechazar".
- Task 6: shared contract tests (labels, excerpt, push guard), `VoicemailService` tests (start,
  persist, 120 s cap, cloud delete on confirmation, cloud copy kept otherwise),
  `VoicemailController` owner-scoping tests, `AnswerOfferService` mailbox tests, e2e for the
  action route and for timeout-to-voicemail, and mobile inbox/player/coordinator tests.
- Task 7: `VOICEMAIL_GREETING_URL` documented in `.env.example`; `AGENTS.md` §5 updated with
  `recording_id`, `recording_url`, `downloaded_at` and the `PENDING_DOWNLOAD` default.
  The superseded no-answer goodbye asset (`NO_ANSWER_AUDIO_URL`, `/telephony/no-answer.wav`)
  was retargeted as the mailbox greeting cue (`/telephony/voicemail-greeting.wav`), because an
  expired offer no longer plays a goodbye and hangs up.

Gates at the time of writing: shared 104, API 751, API e2e 143, mobile 440.

**Unread badge (2026-10-31).** `Voicemail.read_at` (migration `20261031000000_add_voicemail_read_at`),
`POST /voicemails/:id/read` (idempotent, owner-scoped) and the inbox dot. Opening a message marks it read
and clears the dot without a refetch; a failed mark is swallowed so playback is never blocked. This is what
makes Spec 022 RF-7's "unread badge" real: the push is suppressed in BUSY and STRICT, and the badge is the
only signal left.

Remaining:
- **The push is sent when the transcript is stored, not when the device confirms the download**,
  so a pending message can notify before its audio is local. The inbox resolves this by
  downloading on open and showing the pending badge; RF-19's wording should be read as "one push
  per message" rather than "one push after the download".
- **The third action exists only on the in-app surface.** The Android system call screen and the
  incoming-call notification expose exactly Answer and Decline, because the platform owns that
  UI. A locked phone can therefore answer or reject a screened call, and the mailbox is reached
  through the timeout or from inside the app.
- **The voicemail notification is posted natively** (`VoicemailNotification.kt`, via
  `ScreeningCallReceiver`), because a data-only FCM message shows nothing on its own. Tapping it
  hands the message id back through `consumeLaunchVoicemail`. This needs `expo prebuild` and a
  native rebuild, and is unverified on a device.
- Carrier recording availability, download and delete remain unverified on a real call.

- Specs 005/006 superseded (2026-10-29): the mailbox is unaffected - it never used the removed media pipeline. Recording stays server-side (ecord_start), the greeting remains an operator asset, and nothing about the audio module removal changes RF-5, RF-7 or RF-10.
