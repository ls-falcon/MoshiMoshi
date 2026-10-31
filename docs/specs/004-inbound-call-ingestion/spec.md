# Spec 004 — Inbound Call Ingestion

## Context and Objective

The virtual assistant, call screening, and preventive filtering engines depend on receiving and processing inbound call signaling events from Telnyx. Each registered user receives calls on a dedicated Telnyx virtual number rather than their personal SIM number. This specification defines the automatic provisioning of the virtual number upon verification, ingestion of Telnyx Call Control webhooks, idempotent call record creation indexed by `telnyx_call_control_id`, origin number normalization, linking calls to the recipient user, and presenting the incoming call history on a mobile screen.

## Users / Actors

- **Registered user**: the account holder who owns the assigned virtual telephone number.
- **Call originator**: the external telephone party initiating an inbound call.
- **Telephony provider**: Telnyx Call Control API emitting call signaling webhooks.
- **System**: the backend ingestion service processing webhooks, creating call records, and rendering history on mobile.

## User Stories

- US-1: As a registered user, I want a dedicated virtual phone number automatically assigned to my account upon verification, so that I can receive calls for screening.
- US-2: As a registered user, I want incoming call events to be attributed unambiguously to my account, so that my personal filters process only my calls.
- US-3: As a registered user, I want a mobile call history screen in Spanish, so that I can easily see who called, when, and how the call was handled.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN an account transitions to verified status, THE SYSTEM shall atomically assign exactly one dedicated Telnyx virtual number to the user from the pre-allocated inventory pool.
- RF-2: THE SYSTEM shall enforce that each user holds at most one active virtual telephone number.
- RF-3: WHEN an inbound call signaling webhook is received from Telnyx, THE SYSTEM shall extract the unique `telnyx_call_control_id`, origin number, destination number, and start timestamp.
- RF-4: WHEN an inbound call arrives, THE SYSTEM shall normalize the origin telephone number to strict E.164 format.
- RF-5: WHEN an inbound call arrives on a provisioned virtual number, THE SYSTEM shall link the call record to the user holding that virtual number.
- RF-6: WHEN a valid inbound call event arrives, THE SYSTEM shall create an initial call record within a normative latency budget of under 300 milliseconds.
- RF-7: IF a webhook contains a `telnyx_call_control_id` that already exists in the system, THEN THE SYSTEM shall treat the event as an idempotent duplicate and ignore it without creating a secondary record.
- RF-8: IF an inbound call arrives on a number that does not match any active user's virtual number, THEN THE SYSTEM shall reject the call at the signaling level without notifying any user.
- RF-9: IF concurrent inbound calls arrive for the same user, THEN THE SYSTEM shall record each call as an independent call session indexed by its distinct `telnyx_call_control_id`.
- RF-10: WHEN a call hangup or termination webhook is received, THE SYSTEM shall update the call record with the termination timestamp and duration in seconds, but shall not overwrite immutable terminal statuses such as `'BLOCKED_PREFIX'`.
- RF-11: IF a call event cannot be attributed to an active user, THEN THE SYSTEM shall terminate the call session and log the rejection diagnostic.
- RF-12: THE SYSTEM shall provide a mobile call history screen (`CallHistoryScreen`) displaying a scrollable list of inbound calls with origin number, timestamp, duration, and localized status badges in Spanish (`Llamada completada`, `Prefijo bloqueado`, `Llamada silenciosa`, `Robocall bloqueado`, `Contestada`).
- RF-13: THE SYSTEM shall support pull-to-refresh on the mobile call history screen to update the call log.

## Non-Functional Requirements

- RF-14: THE SYSTEM shall ingest and persist inbound call signaling within 300 milliseconds of webhook reception.
- RF-15: THE SYSTEM shall never expose call records or origin numbers to any user other than the owner of the destination virtual number.
- RF-16: THE SYSTEM shall authenticate and validate Telnyx webhook signatures (public key verification) before processing any call event.
- RF-17: THE SYSTEM shall present all client-facing UI messages, status badges, and screen layouts in Spanish, while preserving English for internal error codes, database schemas, and API telemetry.
- RF-18: THE SYSTEM shall list calls in reverse chronological order with the origin number, the start time, the
  duration and the status label.
- RF-19: THE SYSTEM shall offer five history filters: `Todas`, `Bloqueadas`, `Atendidas`, `Transcritas` and
  `Buzón`.
- RF-20: WHEN a filter is selected, THE SYSTEM shall show only that group: calls rejected at signalling
  (prefix, personal blacklist, synthetic voice), calls the user answered, calls with a screening transcript,
  or calls stored as a voicemail.
- RF-21: WHEN the user enters at least two characters, THE SYSTEM shall match them against the origin number
  or the screening transcript, ignoring case and accents.
- RF-22: THE SYSTEM shall combine the active filter and the text query with AND, and shall keep the list
  reverse-chronological in every case.
- RF-23: WHEN a call is selected, THE SYSTEM shall show a detail with the number, start time, duration,
  status, the available transcript and the actions that apply to that call.
- RF-24: WHEN no call matches the active filter or query, THE SYSTEM shall show an empty state that names
  what is being filtered.

## Edge Cases

- **Duplicate Telnyx webhook delivery**: Handled via database unique constraint on `telnyx_call_control_id` under RF-7; duplicate events are acknowledged with HTTP 200 without creating duplicate records.
- **Origin number in national or non-E.164 format**: Normalized to strict E.164 under RF-4 before any database persistence or filter evaluation.
- **Origin number concealed / private / anonymous**: If the caller ID is missing or anonymous, the record is flagged with origin `ANONYMOUS` and routed to the filtering pipeline.
- **Rapid successive calls from the same caller**: Each call generates a unique `telnyx_call_control_id` and is stored as an independent call session under RF-9.
- **Call arrives while user account is suspended**: If user `is_active` is false, the call is rejected immediately at signaling level under RF-11.
- **Hangup webhook for call dropped at signaling**: Updates call duration to 0s while preserving `'BLOCKED_PREFIX'` status under RF-10.
- **Empty call history**: Mobile screen displays an intuitive empty state illustration in Spanish (`No hay llamadas registradas`).

## Out of Scope

- Call filtering decisions: prefixes (Spec 007), personal allow and block lists
  (Specs 015 and 017), and robocall detection (Spec 006).
- Audio streaming, speech-to-text, and active call controls specified in Spec 008.
- Number purchasing and inventory management with Telnyx.
- Porting existing personal SIM numbers to Telnyx.

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-24.
- Simulated Telnyx webhook creates a call record linked to the correct user in <300ms.
- Duplicate webhook submissions with the same `telnyx_call_control_id` do not create duplicate records.
- Calls to unassigned numbers are rejected with proper Telnyx hangup commands.
- End-to-end verification assigns a virtual number to a newly verified user.
- Mobile `CallHistoryScreen` displays calls with Spanish status badges, the five filters, the text search and
  the call detail, and handles pull-to-refresh smoothly.

## Open Questions

- None.
