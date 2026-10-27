# Spec 016 — Caller Identity, Line Type and Risk Level

## Context and Objective

When an unknown number reaches screening, the user has no way to judge who is
calling before deciding: a VoIP line and a reported number look exactly like a
regular mobile caller. This spec adds the identity layer shown on the screening
surface — operator, line type (mobile, fixed, VoIP) and a preventive risk level —
assembled from the carrier's number-lookup data and the internal reputation
database.

The information is advisory in this iteration. It changes what the user sees, not
how the call is routed; routing changes are owned by other specs.

## Users / Actors

- **Registered user**: the recipient who sees the identity panel before deciding.
- **External caller**: the party whose number is looked up.
- **System**: the backend that queries the carrier lookup service and the internal
  reputation database, computes the risk level, and delivers it to the device.

## User Stories

- US-1: As a registered user, I want to see the operator and line type of an unknown
  caller, so that I can recognize lines that are structurally suspicious.
- US-2: As a registered user, I want a visual risk level for the number, so that I
  can decide whether to answer at a glance.
- US-3: As a registered user, I want the information before the assistant finishes,
  so that it is available when I am asked to decide.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN an inbound call from a number absent from both personal lists reaches
  the screening stage, THE SYSTEM shall query the number's carrier and line type.
- RF-2: WHEN the lookup succeeds, THE SYSTEM shall record the operator name and the
  line type classified as mobile, fixed or VoIP.
- RF-3: IF the lookup does not classify the line type, THEN THE SYSTEM shall record
  the line type as unknown and continue.
- RF-4: THE SYSTEM shall compute a risk score between 0 and 100 for every
  screening-bound call, using the number's category and its reports from the last 90
  days. Reports older than 90 days shall not contribute.
- RF-5: IF the number's line type is VoIP and the reputation database does not
  classify the number as a verified entity, THEN THE SYSTEM shall assign a risk
  score of at least 40.
- RF-6: WHEN the risk score is computed, THE SYSTEM shall classify it as low
  (0–39, green), medium (40–69, yellow) or high (70–100, red).
- RF-7: WHEN the combined result is available, THE SYSTEM shall display the
  operator, the line type and the risk level, with the risk colour indicator, on
  the screening surface for that call.
- RF-8: THE SYSTEM shall display the combined result within 1 second of the call
  reaching the screening stage, measured at the 95th percentile.
- RF-9: IF the lookup fails, times out, or the service is unavailable, THEN THE
  SYSTEM shall display the reputation-based risk level with operator and line type
  marked unknown, and shall not delay or block screening.
- RF-10: IF the reputation database has no record for the number, THEN THE SYSTEM
  shall treat its reputation contribution as neutral and still display the combined
  result.
- RF-11: THE SYSTEM shall perform at most one lookup per call.
- RF-12: THE SYSTEM shall not use the identity result or the risk level to alter
  call routing in this iteration.
- RF-13: WHEN the combined result is computed, THE SYSTEM shall persist it with the
  call so that later views of that call show the same operator, line type and risk
  level.
- RF-14: IF the caller terminates the call before the combined result is available,
  THEN THE SYSTEM shall persist whatever was obtained and shall not display the
  panel.
- RF-15: THE SYSTEM shall display unknown values as `Desconocido` and the risk
  levels as Spanish labels, while preserving English for internal statuses and
  telemetry.

## Non-Functional Requirements

- RF-16: THE SYSTEM shall deliver the combined result within 1 second at the 95th
  percentile, counted from the call reaching the screening stage.
- RF-17: THE SYSTEM shall degrade gracefully when the lookup service is slow or
  unavailable, without extending screening beyond the 1-second budget.
- RF-18: THE SYSTEM shall issue at most one paid lookup request per call and shall
  not perform lookups for whitelisted or blacklisted numbers.
- RF-19: THE SYSTEM shall authenticate and authorize access to the identity data so
  that only the owner of the destination virtual number sees it.

## Edge Cases

- **Lookup returns a carrier the system does not recognize**: the value is stored
  verbatim; no failure.
- **Ported number**: the lookup result is authoritative for the current carrier and
  line type; historical values are not preserved.
- **Number outside the lookup service's coverage**: operator and line type are
  unknown; risk is computed from reputation only (RF-9, RF-10).
- **Lookup service rate limit or outage**: no screening delay and no call rejection
  (RF-9).
- **Caller hangs up during the lookup**: result is persisted when obtained and no
  panel is shown (RF-14).
- **Number already reported many times**: reputation contribution raises the score;
  the band mapping from RF-6 still applies.
- **Whitelisted or blacklisted caller**: no lookup is performed (RF-18); the
  screening surface is not shown.
- **Same number calls repeatedly**: each call is looked up once (RF-11); no cache is
  introduced in this iteration.

## Out of Scope

- STIR/SHAKEN attestation, call authentication and verification of caller identity.
- Machine-learned risk models; the score uses the existing reputation data and the
  preventive VoIP heuristic only.
- Caching lookup results across calls.
- Acting on the risk level: blocking, warning playback, or routing decisions.
- Displaying the identity panel outside the screening surface (call history, list
  screens).
- Spam report submission and reputation maintenance (owned by the existing
  reputation spec).

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-19.
- A screening-bound call shows operator, line type and risk level within 1 second at
  p95.
- An unverified VoIP number is displayed with at least a medium (yellow) risk.
- A lookup outage still renders the reputation-based risk with unknown operator and
  line type, and screening proceeds.
- Whitelisted and blacklisted calls trigger no lookup.

## Open Questions

- None. The score uses the category plus reports from the last 90 days (RF-4), and
  the carrier lookup is enabled with its per-call cost accepted; the exact category
  weights are an implementation constant recorded in the plan.
