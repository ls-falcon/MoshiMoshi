# Spec 020 — Temporary “Expecting a Call” Exception

## Context and Objective

A user waiting for a delivery or a service call does not want every unknown number screened or
blocked. This spec adds a temporary exception window of 15, 30 or 60 minutes in which the user
chooses how unknown calls are treated: ring directly, or run basic screening that never blocks.

The window is owned by the device for the timer and UI, and mirrored to the backend so cloud
routing relaxes too. Without that mirror, a call to the Telnyx virtual number would still be
screened in the cloud before it could reach the phone. The device does not evaluate the window for
routing: the backend copy is the authority, and the local row is the UI and retry state.

## Users / Actors

- **Registered user**: activates, monitors and cancels the window.
- **External caller**: an unknown number calling during the window.
- **System**: the backend applies the relaxed mode at signalling; the device shows the window,
  stores the mirror and retries it, then restores the normal configuration at expiry.

## User Stories

- US-1: As a registered user, I want to activate “Esperando llamada” for 15, 30 or 60 minutes, so
  that unknown calls can reach me while I wait.
- US-2: As a registered user, I want to choose between a direct ring and basic screening, so that I
  control how much filtering remains.
- US-3: As a registered user, I want the window to revert and tell me when it ends, so that I do not
  leave my phone unprotected by mistake.
- US-4: As a registered user, I want the timer to restore my rules by itself, so that forgetting about
  the window cannot leave me unprotected.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: THE SYSTEM shall let the user activate the exception for 15, 30 or 60 minutes.
- RF-2: WHEN the user activates the exception, THE SYSTEM shall ask whether unknown calls should
  ring directly or run basic screening.
- RF-3: WHILE the direct-ring mode is active, THE SYSTEM shall route unknown numbers to the device
  without starting the assistant.
- RF-4: WHILE the basic-screening mode is active, THE SYSTEM shall run the assistant but shall never
  block the call; the user still decides.
- RF-5: WHILE the exception is active, THE SYSTEM shall continue to reject numbers in the personal
  blacklist.
- RF-6: WHILE the exception is active, THE SYSTEM shall bypass blocked prefixes for unknown numbers.
- RF-7: WHILE the exception is active, THE SYSTEM shall keep whitelist and blacklist precedence
  unchanged.
- RF-8: THE SYSTEM shall record the active window and its mode on the device and mirror them to the
  backend so cloud routing applies the same relaxation.
- RF-9: WHILE the device has no connectivity, THE SYSTEM shall keep the window stored locally,
  show it with the device clock, and retry the mirror; routing at the carrier relaxes once that
  mirror succeeds.
- RF-10: WHEN the window expires, THE SYSTEM shall restore the configuration in force before
  activation.
- RF-11: WHEN the user cancels the window, THE SYSTEM shall restore the configuration in force
  before activation.
- RF-12: WHEN the window expires or is cancelled, THE SYSTEM shall notify the user that normal
  filtering is back, without sound or vibration, in a dismissible notice.
- RF-12a: WHEN the restore job runs, THE SYSTEM shall restore every expired account regardless of its
  availability profile, returning it to the profile in force before activation (Spec 022 RF-15).
- RF-13: THE SYSTEM shall show the active mode and the remaining time, with a cancel action.
- RF-14: THE SYSTEM shall not change the outcome of a call already in progress when the window is
  activated, expires or is cancelled.
- RF-15: IF the backend cannot be reached when the user activates the window, THEN THE SYSTEM shall
  keep the local window active and retry the mirror.
- RF-16: THE SYSTEM shall authenticate and authorise the exception so that only the account owner
  can read or change it.
- RF-17: THE SYSTEM shall present the activation, the mode choice, the remaining time, the cancel
  action and all user-facing messages in Spanish, while preserving English for internal statuses.

## Non-Functional Requirements

- RF-18: THE SYSTEM shall apply the exception to inbound signalling before the assistant is started.
- RF-19: THE SYSTEM shall not extend the 300 ms normative filter budget for a call arriving during
  the exception.
- RF-20: THE SYSTEM shall keep the exception independent of the assistant: activating it shall not
  start, stop or alter a screening session.

## Edge Cases

- **Device offline at activation**: the local window starts and the backend mirror is retried;
  cloud calls remain normally filtered until the mirror succeeds.
- **Device offline at expiry**: the screen stops showing the window at expiry using its own clock; the
  backend mirror expires on its recorded timestamp and the read paths treat the window as expired even
  before the restore job runs.
- **User changes the mode while the window is active**: the new mode applies to subsequent calls;
  calls in progress are unaffected.
- **User activates again while a window is already active**: the new duration and mode replace the
  current ones and the expiry is recomputed from the new activation.
- **Call arrives exactly at expiry**: the restored configuration applies.
- **Blacklisted number calls during the window**: it is still rejected.
- **Whitelisted number calls during the window**: it still rings directly, as before.
- **Backend mirror fails permanently**: the local window is still shown and retried, and the status
  screen reports that cloud relaxation is not active.

## Out of Scope

- Recurring or scheduled exceptions.
- Per-contact exceptions.
- Changing the assistant's script or the offer deadline during basic screening.
- Acting on the transcript or the reputation of the caller during the window.
- iOS (Android only, per AGENTS.md §10).

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-20.
- The user can start a 15/30/60-minute window in either mode, see the remaining time and cancel it.
- Unknown calls ring directly or go through non-blocking screening, according to the mode.
- Blacklisted numbers are still rejected; blocked prefixes are bypassed.
- Expiry and cancel restore the previous configuration and notify the user.

## Open Questions

- None. The two modes, the 15/30/60 durations, the blacklist-still-blocks rule and the hybrid
  device/backend ownership are decided.
