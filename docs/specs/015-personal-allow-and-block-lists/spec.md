# Spec 015 — Personal Allow and Block Lists

## Context and Objective

Users need to govern who reaches them before any automated judgement runs: trusted
numbers must skip the assistant entirely, and unwanted numbers must be cut at
signaling without ringing, vibrating, reaching the assistant, or reaching voicemail.
Spec 007 covers number *prefixes*; this spec covers individual numbers and is the
first owner of the two personal lists.

> **Privacy basis.** Raw lists and contact data never leave the device. The cloud
> stores only a keyed, non-reversible hash of each listed number, so it can answer
> "is this number in the list?" for a number it already received without holding the
> list or anything from which the entries can be reconstructed. This is the form the
> privacy rules permit (`constitution.md` §1, `AGENTS.md` §2.2/§2.3/§11.2); it
> replaces the earlier per-call verdict-only interaction.

Each number belongs to at most one list: adding it to one removes it from the
other, so no call is ever governed by two contradictory rules. Personal lists take
precedence over every adaptive, reputational or AI-based rule.

> **Evaluation decision (2026-11-01).** The backend is the only evaluator: it holds the keyed membership
> and answers at signalling. The device stores the raw lists for editing and sync, derives the hashes, and
> does not run a call-time filter. A native `CallScreeningService` was considered and will not be built;
> offline edits take effect once the sync succeeds.

## Users / Actors

- **Registered user**: the account holder who administers both lists on their device.
- **External caller**: the party whose number is matched against the lists.
- **System**: the cloud service that evaluates the keyed membership at call signalling. The device stores and edits the raw lists and derives the keyed delta; it does not evaluate calls.

## User Stories

- US-1: As a registered user, I want to add, list, edit and delete numbers in my
  "Contactos Permitidos" and "Números Bloqueados" lists, so that I control who
  bypasses the assistant and who is permanently rejected.
- US-2: As a registered user, I want to import my device contacts into the list I am
  viewing, so that I do not have to type the people I trust, or the ones I block, one
  by one.
- US-3: As a registered user, I want whitelisted numbers to ring my phone directly,
  so that trusted people never hear the assistant.
- US-4: As a registered user, I want blacklisted numbers cut silently at signaling,
  so that they cannot ring, vibrate, or reach voicemail.
- US-5: As a registered user, I want my lists to outrank every automatic rule, so
  that the system never overrides an explicit decision I made.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN an authenticated user submits a number for either list, THE SYSTEM
  shall normalize it to E.164 format before evaluating or storing it. Each list
  shall hold at most 1,000 entries; an addition beyond that limit is rejected with a
  message in Spanish and leaves the list unchanged.
- RF-2: THE SYSTEM shall list every entry of each list with its E.164 value, its
  list, and the date it was added.
- RF-3: THE SYSTEM shall allow the user to edit the number of an existing entry,
  applying the same validation and uniqueness rules as an addition.
- RF-4: THE SYSTEM shall allow the user to delete any entry from either list.
- RF-5: IF a submitted value cannot be normalized to a valid E.164 telephone number,
  THEN THE SYSTEM shall reject the operation, store nothing, and report the
  validation error in Spanish.
- RF-6: IF the submitted number already exists in the target list, THEN THE SYSTEM
  shall reject the operation as a duplicate and leave the list unchanged.
- RF-7: WHEN a number is added or edited into one list while present in the other,
  THE SYSTEM shall remove it from the other list in the same operation, so that a
  number is never a member of both lists.
- RF-8: WHEN the user starts a contact import, THE SYSTEM shall offer the device
  contacts that are absent from both lists, and shall add to the list currently shown
  only the contacts the user confirms.
- RF-9: THE SYSTEM shall perform the contact import entirely on the device and shall
  never transmit contact names, contact metadata, or the imported entries.
- RF-10: IF the user cancels or abandons a contact import, THEN THE SYSTEM shall add
  no entries.
- RF-11: THE SYSTEM shall not store in the cloud the plaintext contents of either
  list, contact names, or any representation from which the entries can be
  reconstructed.
- RF-12: WHEN a list changes on a device with connectivity, THE SYSTEM shall apply
  the change to call evaluation within 5 seconds.
- RF-13: IF the device has no connectivity when a list changes, THEN THE SYSTEM shall
  persist the change locally and apply it to call evaluation within 5 seconds of
  connectivity returning.
- RF-14: WHILE a number is in the whitelist, THE SYSTEM shall route its calls per
  Spec 017 and shall never send the call to screening, even when the number is also
  covered by a blocked prefix (Spec 007).
- RF-15: WHILE a number is in the blacklist, THE SYSTEM shall reject its calls at
  signaling within the 300 ms normative filter budget.
- RF-16: WHEN a blacklisted call is rejected, THE SYSTEM shall not ring, vibrate or
  notify the user, shall not start the assistant, and shall not offer voicemail.
- RF-17: WHEN a blacklisted call is rejected, THE SYSTEM shall record it with status
  `'BLOCKED_BLACKLIST'` and treat that status as immutable against later provider
  hangup events.
- RF-18: THE SYSTEM shall evaluate the personal lists before any adaptive,
  reputational or AI-based rule, and a list match shall take precedence over all of
  them. A whitelist entry outranks a blocked prefix; a blacklist entry and a blocked
  prefix both reject.
- RF-19: WHEN both lists are empty, THE SYSTEM shall route calls exactly as if this
  feature did not exist.
- RF-20: WHILE a call from a listed number is in progress, THE SYSTEM shall not
  change that call's outcome when the lists change.
- RF-21: THE SYSTEM shall present the list management screen, the import flow, all
  validation messages and all empty states in Spanish, while preserving English for
  internal statuses and telemetry.

## Non-Functional Requirements

- RF-22: THE SYSTEM shall complete list evaluation during inbound signaling within
  300 milliseconds.
- RF-23: ~~THE SYSTEM shall complete local list lookup on the device within 5 milliseconds per incoming
  number.~~ **Superseded (2026-11-01):** the device does not evaluate calls. The backend answers
  whitelist/blacklist membership with one indexed HMAC equality lookup inside the 300 ms signalling
  budget (RF-22). There is no native `CallScreeningService` and none will be added.
- RF-24: THE SYSTEM shall keep the cloud-side membership representation
  non-reversible: neither the stored values nor any single API response shall allow
  reconstructing the list contents.
- RF-25: WHEN the device has no connectivity, THE SYSTEM shall keep the lists editable and queue the
  change locally, applying it to call evaluation once the keyed sync succeeds.
- RF-26: THE SYSTEM shall display the device contact name that corresponds to a listed number, stored only
  in the device database and refreshed from the agenda in the background, and shall never transmit that
  name or any contact metadata.

## Edge Cases

- **Number typed in national format, with spaces, hyphens or a leading zero**:
  normalized to E.164 under RF-1 before any comparison.
- **Contact already in either list**: not offered by the import (RF-8) and never
  added, preserving mutual exclusivity (RF-7).
- **Contact renamed or created after the number was listed**: the next background
  refresh overwrites the stored name (RF-26). A contact deleted from the agenda
  leaves the last known name on the row.
- **Contact deleted from the device agenda after being imported**: the whitelist
  entry remains until the user removes it; the import is a copy, not a live link.
- **Blacklist change made while offline**: queued on the device and effective at cloud signalling once
  the sync succeeds (RF-13); a call arriving in the interim is still evaluated by the cloud's previous
  membership state.
- **What the blocked caller hears**: the carrier's own rejection announcement, because the
  call is refused before it is answered (RF-15, RF-16). The system speaks nothing to the
  caller and must not answer the call to do so.
- **A carrier that re-routes a refused call**: the refusal is a called-party answer, so an
  upstream carrier is not invited to re-present the same dial over another route. Each leg
  it does create is a separate call and is recorded separately (RF-17).
- **List change while a call from that number is ringing**: applies only to
  subsequent calls (RF-20).
- **Duplicate submission from a retried request**: rejected as a duplicate (RF-6)
  and does not create a second entry.
- **Both lists empty**: routing is unchanged (RF-19).
- **Whitelist entry is also covered by a blocked prefix (Spec 007)**: the whitelist
  wins, because the per-number decision is more specific than the prefix rule
  (RF-14, RF-18).
- **Addition beyond the 1,000-entry limit**: rejected with a Spanish message and the
  list is left unchanged (RF-1).
- **Invalid stored entry after an import of malformed contact data**: skipped at
  import time under RF-5; it is never persisted.

## Out of Scope

- Prefix blocking and prefix management (Spec 007).
- Reputation, operator lookup and risk scoring (Spec 016).
- The whitelisted call path itself, the native ringing surface and voicemail
  handoff (Spec 017).
- Voicemail transcription, playback and notification (a future spec).
- Bulk import from files or CSV; only the device contact agenda is importable.
- Multiple devices per account; the account continues to assume one registered
  device.
- Adaptive or AI-based rules and their tuning.

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-25.
- Adding a number to one list removes it from the other, with the UI naming the list
  it left.
- Contact import offers only absent contacts, adds only confirmed ones, and
  transmits nothing but the derived membership.
- A blacklisted call is rejected at signaling in <300 ms with no ring, vibration,
  notification, assistant, or voicemail, and is recorded as `'BLOCKED_BLACKLIST'`.
- A whitelisted call bypasses screening and is routed per Spec 017.
- A list change reaches call evaluation within 5 seconds on a connected device.

## Open Questions

- None. The list cap (1,000 per list), the per-entry immediate sync, and the
  whitelist-over-prefix precedence are decided; RF-1 and RF-14 record them.
