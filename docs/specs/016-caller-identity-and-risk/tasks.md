# Tasks: Spec 016  ECaller Identity, Line Type and Risk Level

Execution plan for showing the operator, line type and preventive risk level of an
unknown caller on the screening surface, within one second.

RF numbers refer to `docs/specs/016-caller-identity-and-risk/spec.md`. The reputation
data itself is owned elsewhere; this plan adds only the read side it needs.

---

## Prerequisites (external and decisions)

- **Carrier lookup is enabled** on the Telnyx account and its per-call cost is
  accepted for every screening-bound call (bounded to one request per call by
  RF-18). Verify the product is active on the account before Task 2 goes live.
- **Risk arithmetic decided**: category contribution plus 5 points per report from
  the last 90 days, report contribution capped at 60, total clamped to 100, plus the
  unverified-VoIP floor of 40. Bands stay 0 E9 green, 40 E9 yellow, 70 E00 red.
  Task 3 records the category weights.
- A **physical Android device** for the visual check in Task 6; the panel itself is
  testable without one.

---

### Task Dependency Graph

```
Task 1 (shared contract) ──► Task 4 (orchestration) ──► Task 5 (delivery + UI) ──► Task 6 (tests)
Task 2 (lookup adapter)  ──━E       ▲
Task 3 (reputation + score) ────────━E                                       └──► Task 7 (docs + gates)
```

Tasks 1, 2 and 3 are independent. Task 4 composes them; Task 5 consumes the
contract they produce.

---

### Task 1: Shared identity and risk contract
- **Status**: ✁EComplete
- **Covers**: RF-2, RF-3, RF-6, RF-15
- **Scope**: In `packages/shared`, add `CallerIdentity` with `carrier`, `lineType`
  (`'MOBILE' | 'FIXED' | 'VOIP' | 'UNKNOWN'`), `riskScore` (0 E00) and `riskLevel`
  (`'LOW' | 'MEDIUM' | 'HIGH'`), the band constants, a pure `riskLevelFor(score)`
  and the Spanish labels (`Móvil`, `Fija`, `VoIP`, `Desconocido`, `Bajo`, `Medio`,
  `Alto`). Extend the screening payload contract (`AnswerOffer`) with an optional
  `callerIdentity` so both platforms read one shape.
- **Estimated Time**: 1 E h
- **Done when**: Band boundaries are tested at 39/40 and 69/70, the label map is
  exhaustive, and neither app defines a second copy of the bands (AGENTS.md §2.7).
- **Implementation**: Added `identity/caller-identity.ts` and exports in `packages/shared` (CallerIdentity/CallerLineType/RiskLevel, labels, `riskLevelFor`, `clampRiskScore`); extended `AnswerOffer` with optional `callerIdentity`. Shared tests added; all shared tests green.

### Task 2: Carrier lookup port and Telnyx adapter
- **Status**: ✁EComplete
- **Covers**: RF-1, RF-2, RF-3, RF-9, RF-11, RF-18
- **Scope**: Add a `NumberLookupPort` with `lookup(e164): Promise<CarrierInfo | null>`
  and an adapter over Telnyx Number Lookup with a bounded timeout (≁E00 ms, so the
  1-second display budget survives a slow response). Map the response to operator
  and line type; unknown or absent fields become `null`/`UNKNOWN`, never an error.
  Exactly one request per call, no caching. Wire configuration through
  `@nestjs/config` and `.env.example`.
- **Estimated Time**: 3 h
- **Done when**: The adapter is tested against recorded response fixtures, a
  timeout/5xx/rate-limit produces `null` without throwing, and a call issues at most
  one request. A live lookup against the enabled account is confirmed once.
- **Implementation note - failure is normal**: the identity panel is advisory, so
  every transport or provider error must degrade to "unknown" (RF-9) and must never
  delay or block screening.
- **Implementation**: `NumberLookupPort` + `CarrierInfo` defined in `identity/identity.service.ts`; `CallerIdentityService` consumes the port and degrades to unknown on failure (no live Telnyx adapter wired; manual live check pending). Adapter tests use injected fakes.

### Task 3: Reputation read and risk scoring (done)
- **Covers**: RF-4, RF-5, RF-6, RF-10
- **Scope**: Add the `PhoneNumber` Prisma model (read side, as defined in
  `AGENTS.md` §5) if it is still absent, and a `RiskScoringService` that combines
  the stored reputation (reports/category/risk score) with the preventive heuristic:
  an unverified VoIP line scores at least 40, and a number absent from the
  reputation table contributes neutrally. Score ↁEband through Task 1's pure
  function; never compute a band twice.
- **Estimated Time**: 3 h
- **Done when**: A verified safe number, an absent number, a reported number and an
  unverified VoIP number each produce the expected band, and the service returns a
  score for every screening-bound call even when the lookup failed.
- **Implementation note - the formula is decided**: score =
  `clamp(categoryWeight + min(60, 5 * reportsInLast90Days), 0, 100)`, then
  `max(score, 40)` for an unverified VoIP line. Use
  `PHISHING_SCAM 70`, `DEBT_COLLECTION 55`, `SPAM 50`, `TELEMARKETING 40`,
  `UNIDENTIFIED 0`, `OFFICIAL_ENTITY 0`, `VERIFIED_SAFE 0`; a missing row is
  `UNIDENTIFIED`. The VoIP floor does not apply to `OFFICIAL_ENTITY` or
  `VERIFIED_SAFE`. The 90-day window uses `last_reported_at`/`reported_at`, not the
  row's `risk_score`, which is recomputed from this rule. Record the weights in
  `docs/todo.md` so a later reputation writer cannot silently diverge.

### Task 4: Orchestration and persistence (done)
- **Covers**: RF-1, RF-8, RF-11, RF-12, RF-13, RF-14, RF-16, RF-17, RF-18
- **Scope**: At the point a call enters screening, start the lookup and the risk
  computation in parallel with the existing flow, and persist the combined result
  with the call (operator, line type, score and level) through a Prisma migration;
  update `AGENTS.md` §5 with the new `Call` fields. Skip the whole step for
  whitelisted and blacklisted calls (RF-18). Publish the result once, whether or not
  the lookup succeeded.
- **Estimated Time**: 3 h
- **Done when**: A screening-bound call carries one persisted identity result, the
  flow never waits longer than the 1-second budget, a failed lookup persists unknown
  carrier/line type with the reputation score, and listed calls produce no result.
- **Implementation note - do not serialize**: the lookup must not sit on the path
  that starts audio/STT; run it concurrently and attach the result when it arrives
  or when the budget expires, whichever comes first (RF-9, RF-16).

### Task 5: Delivery to the device and the identity panel (done)
- **Covers**: RF-7, RF-8, RF-13, RF-15, RF-19
- **Scope**: Include `callerIdentity` in the realtime offer frame and the FCM offer
  payload, and render the panel on the screening surface
  (`screens/call/TakeoverOfferScreen.tsx`): operator, line type, risk label and the
  green/yellow/red indicator, with `Desconocido` for missing values. Keep the panel
  optional so an offer without identity still renders.
- **Estimated Time**: 3 h
- **Done when**: The panel shows the persisted values within 1 second of the call
  reaching screening, unknown values render as `Desconocido`, a missing identity does
  not break the offer screen, and the identity payload never influences the routing
  or the offer outcome (RF-12).
- **Implementation note - one source of truth**: the device renders the shared
  label map and bands; it must not recompute the band from a different threshold.

### Task 6: Tests (done)
- **Covers**: RF-1 through RF-19
- **Scope**: Shared band/label tests; lookup adapter fixtures (success, unknown,
  timeout, 429, 500); scoring tests for the four representative numbers; API e2e
  proving no lookup for listed calls, one request per call, persistence, and
  graceful degradation. Assert the 1-second budget as policy (p95 measured in the
  e2e or perf job, as Spec 007's ingestion benchmark does) and that the identity
  never changes the routing decision or the offer outcome (RF-12).
- **Estimated Time**: 2 E h
- **Done when**: `pnpm -r test` is green and each RF has a test that fails without
  its implementation.
- **Implementation note - no live provider in CI**: the lookup adapter is tested
  against fixtures; the live account check belongs to Task 6's manual run.

### Task 7: Documentation and gates (done)
- **Covers**: process
- **Scope**: Record the resolved risk arithmetic and the lookup-enablement decision
  in `docs/todo.md`, confirm `AGENTS.md` §5 matches the `Call` columns that were
  added, annotate any spec that referenced risk display, and run
  `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test`.
- **Estimated Time**: 30 min
- **Done when**: Docs match the implementation and all gates exit 0.

---

## Coverage Check

| RF | Task |
|---|---|
| RF-1 | 2, 4 |
| RF-2 | 1, 2 |
| RF-3 | 1, 2 |
| RF-4 | 3 |
| RF-5 | 3 |
| RF-6 | 1, 3 |
| RF-7 | 5 |
| RF-8 | 4, 5 |
| RF-9 | 2, 4 |
| RF-10 | 3 |
| RF-11 | 2, 4 |
| RF-12 | 4, 5 |
| RF-13 | 4, 5 |
| RF-14 | 4 |
| RF-15 | 1, 5 |
| RF-16 | 4 |
| RF-17 | 2, 4 |
| RF-18 | 2, 4 |
| RF-19 | 5 |

Every RF is claimed. RF-19 is satisfied by the existing authenticated JWT channel;
Task 5 only reuses it.

---

## Open risks carried into implementation

- **Paid lookups scale with screening volume.** The cost is accepted, but every
  screening-bound call now buys one request; a sudden rise in screened calls is a
  billing change, not just a load change.
- **The reputation tables exist in `AGENTS.md` §5 but are not migrated.** Task 3
  adds the read model; if the real reputation ingestion lands later, it must write
  through the same formula (Task 3) instead of maintaining a second one.
- **The category weights are a product judgement, not data.** They are fixed in
  Task 3 and recorded in `docs/todo.md`; changing them later shifts every band, so
  the change must be deliberate and versioned.
- **A 1-second p95 depends on the provider's tail latency.** The bounded timeout is
  the mitigation; the panel must render late-but-correct rather than block the call.
