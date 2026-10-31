# Spec 023 — Collaborative Post-Call Reporting

## Context and Objective

Caller reputation is only as good as what users say about a number. The read side already exists: the
scoring engine derives a risk score from a number's category and the reports it received in the last 90
days. Nothing writes to it, so every number stays `UNIDENTIFIED` forever.

This spec adds the write side — a rating offered from the call detail after the call has ended — together
with the anti-abuse rules a collaborative database needs: one report per account per number per window, and
a floor of distinct reporters before a number's category can move at all. A single user can therefore
contribute, but cannot relabel a number used by everyone else.

## Users / Actors

- **Registered user**: rates or reports a number after a call.
- **Reported number's owner**: represented only by aggregates; never identified.
- **System**: validates, stores, aggregates and recalculates the reputation score.

## User Stories

- US-1: As a registered user, I want to report a number after a call so that the next person knows what it
  was before answering.
- US-2: As a registered user, I want a delivery call to count as legitimate rather than as spam, so that
  useful numbers are not driven into the block list.
- US-3: As a registered user, I want my report never to be traceable to me.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN the user opens the detail of a call whose origin number is not in the personal whitelist, THE
  SYSTEM shall offer the action "Reportar número".
- RF-2: THE SYSTEM shall offer exactly four report categories: Cobranza, Ventas, Fraude and Delivery.
- RF-3: THE SYSTEM shall accept an optional comment of up to 200 characters.
- RF-4: WHEN the user submits a report, THE SYSTEM shall store the category, the comment and the report
  instant against that number and that account.
- RF-5: THE SYSTEM shall keep at most one report per account per number per 90 days.
- RF-6: WHEN the same account reports the same number again inside the window, THE SYSTEM shall replace the
  previous category and comment instead of creating a second report.
- RF-7: WHEN at least three distinct accounts reported a number within 90 days, THE SYSTEM shall set that
  number's category to the most frequent reported category in the window.
- RF-8: IF two reported categories tie, THEN THE SYSTEM shall choose the more dangerous of them.
- RF-9: WHILE fewer than three distinct accounts reported a number in the window, THE SYSTEM shall leave the
  number's category unchanged.
- RF-10: THE SYSTEM shall treat Delivery as lowering risk, and Cobranza, Ventas and Fraude as raising it.
- RF-11: WHEN a report is stored, THE SYSTEM shall recalculate the number's reputation score from its
  category and the reports received in the window.
- RF-12: THE SYSTEM shall never expose which account submitted a report, in any response or listing.
- RF-13: IF the origin number is the placeholder used for a concealed caller, THEN THE SYSTEM shall refuse
  the report.
- RF-14: IF the number belongs to the user's own account or to the personal whitelist, THEN THE SYSTEM shall
  refuse the report.
- RF-15: IF the submitted category is outside the closed set, THEN THE SYSTEM shall reject the request.
- RF-16: THE SYSTEM shall present the action, the four categories, the comment field and every feedback
  message in Spanish.
- RF-17: THE SYSTEM shall report the submission result to the user as accepted, replaced or refused, stating
  which of the two happened when a previous report existed.

## Non-Functional Requirements

- RF-18: THE SYSTEM shall never delay or block call handling because of reporting: the report is accepted
  only after the call has ended.
- RF-19: THE SYSTEM shall store a report as a single write plus the score recalculation of that one number.
- RF-20: THE SYSTEM shall treat the report as idempotent per account, number and window, so a retried
  request cannot inflate the count.

## Edge Cases

- **Two devices of the same account**: one report, because the rule is per account, not per device.
- **Number already marked safe by the platform**: user reports cannot move it below the floor of three
  distinct reporters.
- **Comment longer than the limit**: truncated before storage, never rejected for length alone.
- **Number reported by three accounts in different categories**: the majority decides; the tie-break prefers
  the more dangerous label.
- **Report submitted for a call that no longer exists**: refused as unknown.
- **Anonymous caller**: refused, because there is no number to attach the report to.

## Out of Scope

- Moderation of reports, appeals, or a human review queue.
- Weighting reports by user trust, age, or verification status.
- Exposing any list of reports or reporters to clients.
- Reporting during an active call, or from anywhere other than the call detail.
- Recalculating historical risk scores of past calls when a number's category changes.

## Completion Criteria

- Automated tests verify RF-1 through RF-20.
- A number reported by three accounts in the same category changes category and score.
- A number reported twice by the same account keeps one report and one count.
- A whitelisted number and an anonymous caller are both refused with a Spanish message.
- The history detail offers the action only when the number is eligible.

## Open Questions

- None. The category vocabulary, the floor of three reporters, the 90-day window and the one-report-per-
  account rule are decided.
