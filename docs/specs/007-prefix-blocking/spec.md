# Spec 007 — User-Defined Prefix Blocking

## Context and Objective

Commercial call campaigns and organized telemarketing operations often generate calls across entire number series and exchange blocks. Blocking individual telephone numbers after receiving calls fails to prevent incoming harassment from cycling numbers. This specification defines user-configurable telephone prefix blocking scoped by country, including the mobile management interface. Prefix evaluation is executed at signalling time on the backend (<300 ms) to drop calls on the Telnyx virtual number before connection; the mobile client only manages and syncs the rules.

## Users / Actors

- **Registered user**: the account holder configuring national prefix blocklists via the mobile application.
- **Call originator**: the external party whose calling number is matched against blocked series.
- **System**: the telephony filtering service evaluating incoming E.164 numbers against registered prefixes in PostgreSQL and local SQLite.

## User Stories

- US-1: As a registered user, I want to block an entire number prefix for a country, so that callers from unwanted commercial ranges cannot ring my phone.
- US-2: As a registered user, I want blocked prefix calls rejected silently at signaling, so that my device never rings or vibrates.
- US-3: As a registered user, I want to manage my blocked prefixes and review which calls were filtered, so that I maintain full oversight over my blocking rules.
- US-4: As a registered user, I want an intuitive mobile management screen in Spanish, so that I can easily view, register, and delete blocked prefixes on my device.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: THE SYSTEM shall allow an authenticated user to add a blocked prefix by specifying an ISO 3166-1 alpha-2 country code and a numeric prefix string.
- RF-2: THE SYSTEM shall require at least 1 digit after the country calling code for any registered prefix.
- RF-3: IF a submitted prefix contains fewer digits than required or matches only the country calling code, THEN THE SYSTEM shall reject the registration as an overbroad country block.
- RF-4: THE SYSTEM shall normalize all numbers and prefixes to E.164 format before storage or comparison.
- RF-5: THE SYSTEM shall match prefixes using plain leading-character string comparison (`startsWith`) and shall never evaluate prefixes as regular expressions.
- RF-6: IF a user submits a prefix that already exists identically for the same country, THEN THE SYSTEM shall reject the submission as a duplicate.
- RF-7: IF a user submits a prefix that is already covered by an existing shorter prefix for the same country, THEN THE SYSTEM shall reject the prefix as redundant.
- RF-8: IF a user submits a shorter prefix that subsumes one or more existing longer prefixes for the same country, THEN THE SYSTEM shall replace the subsumed longer prefixes with the new broader prefix.
- RF-9: WHEN an inbound call signaling event arrives, THE SYSTEM shall evaluate the origin number against the user's active blocked prefixes within the 300ms normative filter budget.
- RF-10: IF the origin number begins with a registered blocked prefix for that country, THEN THE SYSTEM shall reject the call immediately at the signaling stage with a Telnyx reject/hangup command.
- RF-11: WHEN a call is rejected by prefix matching, THE SYSTEM shall record the call with `final_status` set to `'BLOCKED_PREFIX'` and mark this status as immutable against subsequent provider hangup webhooks.
- RF-12: IF a call is rejected by prefix matching, THEN THE SYSTEM shall suppress all audible, vibration, and push notifications to the user.
- RF-13: THE SYSTEM shall persist blocked prefixes in backend PostgreSQL (`BlockedPrefix`) for cloud signalling evaluation and sync active prefixes to the local mobile SQLite database (`LOCAL_BLOCKED_PREFIX`) for management and display.
- RF-14: WHEN a user modifies or deletes a blocked prefix, THE SYSTEM shall update both PostgreSQL and the mobile SQLite database.
- RF-15: THE SYSTEM shall provide a mobile management screen (`BlockedPrefixesScreen`) displaying registered prefixes grouped by country.
- RF-16: THE SYSTEM shall provide an input form modal on the mobile screen to select a country and enter prefix digits with validation feedback in Spanish.
- RF-17: THE SYSTEM shall provide a swipe-to-delete or remove action for each prefix in the mobile list, synchronizing deletion immediately across SQLite and PostgreSQL.

## Non-Functional Requirements

- RF-18: THE SYSTEM shall complete prefix matching during inbound signalling within 300 milliseconds.
  **Revised (2026-11-01):** matching runs in the backend only. The device stores the prefix rules for
  editing and sync; there is no local 5 ms evaluation path.
- RF-19: THE SYSTEM shall index prefix lookups to ensure \(O(1)\) or logarithmic evaluation regardless of the count of registered prefixes.
- RF-20: THE SYSTEM shall present all client-facing UI messages, input validation errors, and screen layouts in Spanish, while preserving English for internal database states and error codes.
- RF-21: WHEN a call is rejected because of a blocked prefix, THE SYSTEM shall record which range matched.
- RF-22: THE SYSTEM shall show that range in the call history row and in the call detail, as
  `Bloqueado por prefijo <range>`.
- RF-23: THE SYSTEM shall not notify the user by push, sound or vibration for a call rejected by a prefix.

## Edge Cases

- **Origin number from a different country with matching digit sequence**: Not matched under RF-5; country codes form part of the compound evaluation key.
- **Prefix registered while an active call from that series is arriving**: Evaluated atomically; if the call has already completed signaling, the new prefix applies only to subsequent calls.
- **Numbers formatted with hyphens or national zero**: Normalized to E.164 under RF-4 before string matching.
- **User deletes a prefix**: Immediately takes effect under RF-14 and RF-17; subsequent calls from that range are permitted through to the next filter stage.
- **Subsequent hangup webhook arrives from Telnyx**: The system logs duration but does not overwrite `'BLOCKED_PREFIX'` status under RF-11.
- **Empty prefix list**: Mobile screen renders an intuitive instructional state in Spanish (`No tienes prefijos bloqueados`).

## Out of Scope

- Regex or wildcard pattern matching for phone numbers.
- Device contact agenda (Whitelist) management and personal blacklists, owned by
  [Spec 015](../015-personal-allow-and-block-lists/spec.md); the raw lists stay on
  the device and only keyed, non-reversible hashes are held server-side
  (`constitution.md` §1). A whitelist entry outranks a blocked prefix (precedence
  defined in Spec 015).
- Carrier-level network routing outside of Telnyx Call Control.

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-23.
- Registration rejects prefixes with 0 digits after country code.
- Redundant longer prefixes are rejected; broader prefixes replace narrower ones.
- Inbound call matching an active prefix is rejected at signaling in <300ms without ringing the device.
- Call record logged with immutable `final_status = 'BLOCKED_PREFIX'`.
- Mobile `BlockedPrefixesScreen` renders active prefixes, allows adding via validated modal, and supports deletion with instant synchronization.

## Open Questions

- None.
