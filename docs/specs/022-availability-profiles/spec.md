# Spec 022 — Availability Profiles

## Context and Objective

The filtering configuration carried five profile values (`WORK`, `MEETING`, `REST`, `AVAILABLE`,
`CUSTOM`) that were never behaviourally defined, and the one users actually ask for — "Estricto" — did
not exist. This spec replaces them with three profiles, each of which states what happens to an unknown
call, so the user's current activity is a single, predictable switch.

## Users / Actors

- **User**: selects a profile.
- **Unknown caller**: subject to the profile.
- **Whitelisted caller**: rings in every profile.
- **System**: applies the profile at signalling.

## User Stories

- US-1: As a user, I want to choose between Disponible, Ocupado and Estricto so filtering matches what I
  am doing.
- US-2: As a user in Ocupado, I want only calls whose name matched to reach me.
- US-3: As a user in Estricto, I want unknown callers to go straight to voicemail without my phone ringing.
- US-4: As a user, I want the profile to survive a restart so I do not have to set it again.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: THE SYSTEM shall let the user select exactly one of `AVAILABLE`, `BUSY` or `STRICT`.
- RF-2: WHILE the profile is AVAILABLE, THE SYSTEM shall screen unknown calls and offer them to the user.
- RF-3: WHILE the profile is BUSY, THE SYSTEM shall screen unknown calls and offer only calls whose name
  comparison is a match.
- RF-4: WHEN a BUSY call's name comparison is a mismatch or unknown, THE SYSTEM shall let the assistant
  finish the reason question and then hand the call to the voicemail flow, without ringing or presenting an
  offer.
- RF-5: WHILE the profile is STRICT, THE SYSTEM shall hand every unknown call to the voicemail flow after
  answering, without running the assistant, without presenting an offer and without ringing.
- RF-6: WHILE the profile is STRICT, THE SYSTEM shall not request synthetic-voice detection for the call.
- RF-7: WHILE the profile is BUSY or STRICT, THE SYSTEM shall not send a push notification for a stored
  voicemail; the inbox shows an unread badge instead.
- RF-8: THE SYSTEM shall ring whitelisted callers in every profile.
- RF-9: THE SYSTEM shall keep rejecting blacklisted numbers in every profile.
- RF-10: THE SYSTEM shall persist the selected profile so it survives a restart and applies at signalling
  before the assistant starts.
- RF-11: WHEN the user changes profile while a call is in progress, THE SYSTEM shall not change that call's
  outcome.
- RF-12: THE SYSTEM shall mirror the profile to the backend so carrier-side routing applies it.
- RF-13: IF the backend is unreachable when the profile changes, THEN THE SYSTEM shall keep enforcing it
  locally and retry the mirror.
- RF-14: WHILE a temporary exception is active, THE SYSTEM shall apply the exception's mode regardless of
  the profile.
- RF-15: WHEN a temporary exception is restored, THE SYSTEM shall return to the profile in force before
  activation.
- RF-16: THE SYSTEM shall apply the user's custom assistant response only while the profile is AVAILABLE.
  **Deferred (2026-11-01):** the spec does not define which prompt the custom text replaces, so no default is
  invented; see Out of Scope.
- RF-17: THE SYSTEM shall present the three profile names and their consequences in Spanish.
- RF-18: THE SYSTEM shall authorise profile reads and writes so that only the account owner can change them.
- RF-19: IF a stored profile is not one of the three values, THEN THE SYSTEM shall treat the account as
  AVAILABLE.

## Non-Functional Requirements

- RF-20: THE SYSTEM shall read the profile inside the 300 ms normative budget, as one indexed lookup.
- RF-21: THE SYSTEM shall apply the profile to inbound signalling before the assistant is started.

## Edge Cases

- **Profile changed while an exception is active**: the exception wins until it expires; the profile set
  during the window applies afterwards.
- **BUSY call where no name is transcribed**: treated as `UNKNOWN` and handed to the mailbox.
- **STRICT plus a whitelisted caller**: rings (RF-8).
- **STRICT plus a blacklisted caller**: rejected (RF-9).
- **STRICT plus a `DIRECT_RING` exception**: the exception wins (RF-14).
- **Rows holding a deleted profile value**: migrated to `AVAILABLE` (RF-19).

## Out of Scope

- Per-contact profiles, schedules or automatic switching.
- The removed `WORK`, `MEETING`, `REST` and `CUSTOM` profile values.
- The silence filter, removed with the VAD pipeline in Spec 005.
- The custom assistant response (RF-16). The spec does not say which prompt it replaces, so the standard
  script is used for every profile until that is decided; the `CUSTOM_PROFILE` table does not exist yet.

## Completion Criteria

- RF-1 through RF-21 verified by automated tests.
- A manual call in each of the three profiles.
- No account is left holding a deleted profile value after the migration.

## Open Questions

- None.
