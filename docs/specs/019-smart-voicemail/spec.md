# Spec 019 — Smart Voicemail, Local Audio and Notification

## Context and Objective

When the user rejects a screened call or does not decide in time, the caller currently has no way to
leave a message. This spec adds a smart mailbox: the caller is offered a voicemail, the message is
recorded and transcribed by the carrier, the audio is downloaded to the phone, the cloud copy is
deleted, and the user receives a notification with the transcript excerpt and a local player.

The objective is to lose no important information while keeping the audio off the cloud after the
device has it.

## Users / Actors

- **Registered user**: decides from the screening surface and later reads and plays the message.
- **External caller**: leaves the voice message.
- **System**: records, transcribes, downloads, deletes the cloud copy and notifies.

## User Stories

- US-1: As a registered user, I want to send a screened caller to voicemail when I reject or ignore
  the call, so that I do not lose the message.
- US-2: As a registered user, I want the message transcribed and summarised in a notification, so
  that I can judge it without listening.
- US-3: As a registered user, I want the audio stored on my phone and removed from the cloud, so
  that I keep the message privately.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: THE SYSTEM shall present three actions on the screening surface: Accept, Send to voicemail,
  and Reject.
- RF-2: WHEN the user activates Reject, THE SYSTEM shall terminate the call immediately and shall
  not record a voicemail.
- RF-3: WHEN the user activates Send to voicemail, THE SYSTEM shall hand the caller to the mailbox.
- RF-4: WHEN the screening offer expires without a user action, THE SYSTEM shall hand the caller to
  the mailbox.
- RF-5: WHEN a call is handed to the mailbox, THE SYSTEM shall speak a fixed Spanish greeting with the
  assistant's voice, and shall begin recording the caller's message when the greeting ends.
- RF-6: WHILE the mailbox is recording, THE SYSTEM shall transcribe the caller's message.
- RF-7: WHEN the caller stops speaking or the 120-second maximum is reached, THE SYSTEM shall end
  the recording and store the voicemail with the caller's E.164 number and duration.
- RF-8: THE SYSTEM shall store the voicemail transcript in the relational database associated with
  the call.
- RF-9: THE SYSTEM shall make the recorded audio retrievable by the owner's device through an
  authenticated request.
- RF-10: WHEN the device confirms the audio download, THE SYSTEM shall delete the cloud copy of
  that audio.
- RF-11: IF the device cannot download the audio, THEN THE SYSTEM shall retain the cloud copy and
  notify the user with a pending-download state and a retry action.
- RF-12: WHEN the transcript has been stored, THE SYSTEM shall send one push notification with
  the caller number, the transcript excerpt and a play action. The push is not held until the
  audio download. The device downloads the audio automatically when it learns of the message while
  running, and retries later if it could not.
- RF-13: WHEN the user activates the notification, THE SYSTEM shall ensure the local audio is
  downloaded and then open the player screen for that voicemail.
- RF-14: THE SYSTEM shall present a voicemail inbox listing caller, received time, transcript excerpt
  and played/unplayed state.
- RF-15: THE SYSTEM shall keep the local audio until the user deletes it.
- RF-16: WHEN the user deletes a voicemail, THE SYSTEM shall delete both its local audio and its
  transcript.
- RF-17: THE SYSTEM shall not store call audio in the cloud after the device confirmed the download.
- RF-18: THE SYSTEM shall expose a voicemail and its transcript only to the owner of the call.
- RF-19: THE SYSTEM shall present the inbox, the player, the notification text, the pending state and
  all user-facing messages in Spanish, while preserving English for internal statuses.
- RF-20: WHILE the availability profile is BUSY or STRICT (Spec 022), THE SYSTEM shall not send a push
  notification for a stored voicemail; the inbox shows an unread badge instead.
- RF-21: WHEN the user opens a voicemail, THE SYSTEM shall mark it read, and the badge shall clear
  without waiting for the next listing.

## Non-Functional Requirements

- RF-24: THE SYSTEM shall delete the cloud audio within 60 seconds of the device confirming the
  download.
- RF-25: THE SYSTEM shall keep the mailbox flow independent of the assistant: a mailbox call shall
  not start STT/TTS screening prompts.
- RF-26: THE SYSTEM shall not use the voicemail transcript or the fact that a message exists to alter
  call routing.
- RF-27: THE SYSTEM shall keep working when the device is offline at download time: the pending
  state persists and the retry can happen later.
- RF-28: WHEN the owner's device requests the audio of a stored voicemail, THE SYSTEM shall obtain a
  fresh provider link using the stored recording identity, so a download attempted after the
  original link expired still succeeds.
- RF-29: WHILE the app is running, THE SYSTEM shall attempt pending voicemail downloads when it
  starts, when it returns to the foreground, and when it receives a voicemail notification.

## Edge Cases

- **Caller hangs up before the tone finishes**: no recording is stored; the call is recorded as
  missed.
- **Caller leaves a silent message**: the recording is stored with the duration and an empty
  transcript; the notification says the message has no transcript.
- **Transcript arrives after the push**: the push is sent once the transcript exists; a late
  fragment updates the stored transcript without a second push.
- **Device download is interrupted**: the cloud copy is retained and the pending state remains.
- **Provider link expired before the device downloaded**: the backend refreshes it from the stored
  recording identity, so the retry still succeeds (RF-28).
- **The row has no recording identity** (a pre-backfill message): the stored link cannot be refreshed
  and may be dead; the message stays pending until the user deletes it.
- **The app is not running when the message arrives**: the pending download is attempted on the next
  start or foreground return (RF-29).
- **The download is interrupted mid-transfer**: the partial file is discarded, never left as if it
  were the message, and the pending state survives.
- **User deletes the voicemail while the download is pending**: the pending request is cancelled and
  the cloud copy is deleted.
- **Caller reaches the 120-second limit**: the recording ends exactly at the limit and is stored.
- **Two calls leave messages at once**: each message is stored and notified independently.
- **The push is delivered after the user already opened the inbox**: opening the message marks it
  played and the push opens the same player without duplicating it.

## Out of Scope

- Voicemail transcription quality tuning and language detection beyond the engine default.
- Forwarding voicemail to email or another number.
- Transcript editing or search across messages.
- Multi-device mailbox synchronisation; the account still assumes one device.
- Acting on the transcript automatically: no keyword blocking or risk scoring from voicemail text.
- iOS (Android only, per AGENTS.md §10).

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-23.
- Reject hangs up; Send to voicemail and timeout record a message.
- The audio is downloaded, the cloud copy is deleted, and the transcript is stored.
- The push contains the excerpt and opens the player from local storage.
- Deleting a message removes its audio and transcript.
- A failed download keeps the cloud copy and shows a retry state.

## Open Questions

- None. The three actions, the timeout-to-voicemail rule, the retained-then-deleted cloud copy and the
  local-until-deleted audio are decided.
