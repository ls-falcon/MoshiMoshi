# Tasks: Spec 023 — Collaborative Post-Call Reporting

Execution plan for the report write path, its anti-abuse rules and the post-call UI.

RF numbers refer to `docs/specs/023-collaborative-reporting/spec.md`.

---

## Prerequisites (external and decisions)

- **Decisions taken**: four categories with Delivery as a positive one; majority of reports in a 90-day
  window decides a number's category once at least three distinct accounts reported it; one report per
  account per number per 90 days, a resubmission replaces it; whitelisted numbers and concealed callers
  cannot be reported; the action lives in the call detail (Spec 004 RF-23).
- The scoring engine (`computeRiskScore`) already reads category and report count; this spec adds the write
  side only.

---

## Task Dependency Graph

```
Task 1 (schema + categories) ──► Task 2 (report service) ──► Task 3 (endpoint) ──► Task 4 (detail UI) ──► Task 5 (tests) ──► Task 6 (docs + gates)
```

---

### Task 1: Categories, schema and shared contract

- **Covers**: RF-2, RF-10, RF-15
- **Scope**: Add `DELIVERY` to the number categories and map the four user-facing labels onto categories.
  Shared labels and the request/response shapes.
- **Estimated Time**: 1–2 h
- **Done when**: One migration adds the category, and both apps read the labels from the shared package.

### Task 2: Report service and score recalculation

- **Covers**: RF-4 to RF-11, RF-13, RF-14, RF-19, RF-20
- **Scope**: Validate the number against the whitelist and the anonymous placeholder, upsert the report for
  the account and window, aggregate distinct reporters within 90 days, apply the majority and tie-break
  rules, and recalculate the score through the existing engine.
- **Estimated Time**: 4 h
- **Done when**: Three distinct reports change a category, two do not, and a resubmission replaces rather
  than increments.

### Task 3: Report endpoint

- **Covers**: RF-1, RF-12, RF-15, RF-16, RF-17, RF-18
- **Scope**: An authenticated route keyed by the call (or the number) that rejects unknown or ineligible
  calls in Spanish and reports whether the report was accepted or replaced. No response reveals the reporter.
- **Estimated Time**: 2 h
- **Done when**: The endpoint is owner-scoped, refuses the ineligible cases, and never returns identity data.

### Task 4: Call detail and report UI

- **Covers**: RF-1, RF-3, RF-16, RF-17
- **Scope**: The call detail introduced by Spec 004 RF-23 gains the "Reportar número" action, the four
  categories, the optional comment with its limit, and the accepted/replaced/refused feedback.
- **Estimated Time**: 3 h
- **Done when**: The action appears only for eligible numbers and the result is visible after submitting.
- **Implementation**: `apps/mobile/src/screens/call/CallDetailScreen.tsx` over `apps/mobile/src/api/reports.ts`
  (`POST /reports`, token-scoped, unwraps the envelope). The form is offered only when the origin number is
  not the shared `CONCEALED_CALLER_ID` and not in the device's own allow list, read locally through
  `isLocallyWhitelisted` because that list never leaves the phone. A whitelist read that fails is treated as
  "not listed": the backend refuses it anyway, and hiding the action would be the wrong failure direction.
  The category is closed to the four shared labels, the comment is `sanitizeReportComment`-clean and capped
  at 200, and the feedback distinguishes accepted from replaced client-side from the `replaced` flag. A
  refusal shows the API's Spanish message unchanged, so the screen never invents a reason.

### Task 5: Tests

- **Covers**: RF-1 through RF-20
- **Scope**: Shared labels; unit tests for the window, the floor, the tie-break and the negative categories;
  endpoint tests for ownership and refusals; mobile tests for the action's visibility and the feedback.
- **Estimated Time**: 3 h
- **Done when**: `pnpm -r test` is green and each RF has a failing test without its implementation.
- **Implementation**: shared `report.spec.ts` (four labels, the 3/90 constants, tie-break and comment
  sanitation), API `reports.service.spec.ts` (refusals, replacement, floor, tie-break, window) and
  `reports.controller.spec.ts` (token subject, status mapping), mobile `reports.spec.ts` (request shape) and
  `CallDetailScreen.spec.tsx` (action visibility for concealed/whitelisted numbers, the four categories,
  accepted/replaced/refused feedback).

### Task 6: Documentation and gates

- **Covers**: process
- **Scope**: `docs/todo.md`, the history amendments in Specs 004 and 007, `pnpm -r typecheck`, `pnpm -r lint`,
  `pnpm -r test`.
- **Estimated Time**: 30 min
- **Done when**: Docs match the implementation and all gates exit 0.

---

## Coverage Check

| RF | Task |
|---|---|
| RF-1 | 3, 4 |
| RF-2 | 1, 4 |
| RF-3 | 4 |
| RF-4 | 2 |
| RF-5 | 2 |
| RF-6 | 2 |
| RF-7 | 2 |
| RF-8 | 2 |
| RF-9 | 2 |
| RF-10 | 1, 2 |
| RF-11 | 2 |
| RF-12 | 3 |
| RF-13 | 2 |
| RF-14 | 2 |
| RF-15 | 1, 3 |
| RF-16 | 3, 4 |
| RF-17 | 3, 4 |
| RF-18 | 3 |
| RF-19 | 2 |
| RF-20 | 2 |

Every RF is claimed.

---

## Open risks carried into implementation

- **Collusion.** Three accounts are enough to relabel a number; a small group could coordinate. Weighting by
  user trust is explicitly out of scope, so the floor is the only defence for now.
- **Window bookkeeping.** "One report per account per number per 90 days" needs the report's timestamp, not
  its id, to decide replacement; a clock change on the server moves the window for everyone.
- **Search cost.** Spec 004's text search reads `Screening.full_transcript`, which is unindexed. Acceptable
  at the expected volume; a trigram index is the next step if history grows.
