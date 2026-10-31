# Tasks: Spec 004 — Inbound Call Ingestion

Execution plan for Telnyx virtual number provisioning, webhook signature validation, idempotent call ingestion within the 300ms latency budget, mobile call log screen, and lifecycle record updates.

---

### Task Dependency Graph

```
Task 1 (Prisma Call & Virtual Number Schema) ──► Task 2 (Inventory Pool Service) ──┐
                                             ──► Task 5 (Call Record Ingestion) ─┼──► Task 8 (Webhook Controller) ──► Task 11 (E2E Tests)
Task 3 (Telnyx Webhook Signature Guard) ─────────────────────────────────────────┤                               ▲
Task 4 (Signaling Parser & Normalizer) ──────────────────────────────────────────┤                               │
Task 6 (Call Routing & Inactive Guard) ──────────────────────────────────────────┼──► Task 9 (Call Query API) ───┤
Task 7 (Hangup Handler & Status Immutability) ───────────────────────────────────┘             │                 │
                                                                                               ▼                 │
                                                                                    Task 10 (CallHistoryScreen) ─┘
```

---

- [x] **Task 1: Create Prisma Migration for Virtual Numbers and Call Records**
  - **Covers**: RF-1, RF-2, RF-3, RF-5, RF-7, RF-10
  - **Scope**: In `apps/api/prisma/schema.prisma`, extend the existing `VirtualNumberPool` with `assigned_to_user_id` [FK to `User`, nullable, UK]. Define `Call` entity (`call_id` [PK], `user_id` [FK], `telnyx_call_control_id` [UK, string], `origin_number` [string], `started_at` [datetime], `ended_at` [datetime, nullable], `duration_seconds` [int, default 0], `final_status` [string], `calculated_risk_level` [int, default 0]). Run `prisma migrate deploy`.
  - **Estimated Time**: 25 min
  - **Done when**: Migration generates PostgreSQL tables with unique constraints on `telnyx_call_control_id` and 1:1 relation between `User` and `telnyx_number`.
  - **Implementation**: `VirtualNumberPool` is the pre-allocated inventory pool RF-1 refers to — it was created by Spec 001, so this task *extends* it rather than creating a second table under a different name. Earlier drafts of this task called the table `VirtualNumberInventory`; that name was corrected here because `spec.md` only specifies "a pre-allocated inventory pool" and, per AGENTS.md §13, table names belong to the implementation plan rather than the specification. Added `assigned_to_user_id Int? @unique` with `onDelete: SetNull`. New `Call` model added exactly as specified. Migration `apps/api/prisma/migrations/20261002060000_add_call_ingestion_schema/migration.sql`; `prisma generate` succeeded (client v5.22.0). Unique index on `telnyx_call_control_id` gives database-level webhook idempotency (RF-7). `AGENTS.md` §5 updated in the same change to add the `VirtualNumberPool` entry and the `Call.ended_at` field (RF-10 needs an end instant; the AGENTS table did not list one). The migration is verified against a live PostgreSQL 16 server by the gated performance suite (`test/perf/inbound-call.perf-spec.ts`, `pnpm --filter @moshimoshi/api test:perf`) and applied to the local development database.

- [x] **Task 2: Implement Virtual Number Inventory Pool Allocation Service**
  - **Covers**: RF-1, RF-2
  - **Scope**: Create `VirtualNumberService` in `apps/api/src/modules/telephony/services/virtual-number.service.ts`. Provide `assignVirtualNumberToUser(userId: number)` that finds an unassigned inventory number, locks the row in a transaction, updates `is_assigned = true`, and links it to `User.telnyx_number`. Prevent allocating more than one number per user.
  - **Estimated Time**: 25 min
  - **Done when**: Unit test confirms atomic assignment of an available virtual number to a user; duplicate assignment throws conflict; empty pool throws a descriptive error.
  - **Implementation**: `assignVirtualNumberToUser(userId, store?)` in `apps/api/src/modules/telephony/services/virtual-number.service.ts`. Allocation is a compare-and-swap: the candidate is read with `is_assigned: false` and the update re-asserts that predicate, so a concurrent claim yields `count: 0` → `ConflictException` instead of a double assignment. The optional `store` parameter (typed `VirtualNumberStore = Pick<PrismaService, 'user' | 'virtualNumberPool'>`) lets `RegistrationService` pass its `$transaction` handle so the pool claim and `User.telnyx_number` land atomically. 9 unit tests: atomic assignment, one-number-per-user conflict, empty pool `ServiceUnavailableException`, user-not-found, CAS race, transaction-handle path.

- [x] **Task 3: Implement Telnyx Webhook Signature Verification Guard**
  - **Covers**: RF-16
  - **Scope**: Implement `TelnyxWebhookGuard` in `apps/api/src/modules/telephony/guards/telnyx-webhook.guard.ts`. Extract `telnyx-signature-ed25519` and `telnyx-timestamp` headers. Verify cryptographic signature against request raw body using Telnyx public key configured in environment variables.
  - **Estimated Time**: 25 min
  - **Done when**: Guard passes webhooks with valid cryptographic signatures; rejects forged or tampered webhooks with 401 Unauthorized.
  - **Implementation**: `TelnyxWebhookGuard` plus a pure `verifyTelnyxSignature()` helper (no request, no config, no throw) so the crypto core is testable with a generated Ed25519 pair. Verifies base64 signature over `` `${telnyx-timestamp}|${rawBody}` ``; raw 32-byte key is wrapped in the fixed Ed25519 SPKI header so no OpenSSL call is needed. Fails **closed** (401) when `TELNYX_PUBLIC_KEY` is absent, so a misconfigured deployment blocks traffic instead of trusting forged webhooks. Rejects stale timestamps (>300s, Telnyx's guidance) to stop replay of captured requests. 12 unit tests. `main.ts` now creates the app with `rawBody: true`, which the guard requires; `apps/api/.env.example` and `test/support/test-env.ts` document `TELNYX_PUBLIC_KEY`.

- [x] **Task 4: Implement Inbound Webhook Parser and E.164 Normalizer**
  - **Covers**: RF-3, RF-4
  - **Scope**: Create `CallEventParserService` in `apps/api/src/modules/telephony/services/call-event-parser.service.ts`. Parse Telnyx Call Control event types (`call.initiated`, `call.answered`, `call.hangup`). Extract `call_control_id`, `from`, `to`, and start time. Normalize `from` to E.164 using `@moshimoshi/shared`. Handle private/anonymous origin numbers as `'ANONYMOUS'`.
  - **Estimated Time**: 20 min
  - **Done when**: Parses incoming webhook payload accurately, extracting clean E.164 origin numbers and `telnyx_call_control_id`.
  - **Implementation**: `apps/api/src/modules/telephony/services/call-event-parser.service.ts`. Parsing is **total** — a malformed or unsupported event returns `supported: false` and never throws, which is what lets the controller always answer 200 (RF-16). Normalization uses the single shared `normalizePhoneNumber` from `@moshimoshi/shared` (Constitution §7) with the `DEFAULT_COUNTRY_CODE` hint; a concealed/unparsable origin becomes the literal `ANONYMOUS` rather than an empty string (RF-4). 15 unit tests.

- [x] **Task 5: Implement Inbound Call Ingestion Service with <300ms Budget and Idempotency**
  - **Covers**: RF-5, RF-6, RF-7, RF-9, RF-14
  - **Scope**: Create `InboundCallService` in `apps/api/src/modules/telephony/services/inbound-call.service.ts`. Check if `telnyx_call_control_id` already exists. If yes, return existing record (idempotent duplicate). If no, find recipient user by `telnyx_number`, create `Call` record with `started_at = NOW()`, `final_status = 'RINGING'`. Ensure database transaction completes in <50ms (well under the 300ms total budget).
  - **Estimated Time**: 25 min
  - **Done when**: Benchmark test confirms call record creation completes in under 50ms in PostgreSQL; duplicate webhook delivery does not insert duplicate rows.
  - **Implementation**: `handleInitiatedCall` is deliberately short — one existence check, one recipient lookup, one insert. Idempotency is guaranteed by the **unique index**, not by the check: two deliveries can both pass the existence check, so the second insert raises `P2002` and the loser reads the winner's row instead of erroring. `inbound-call.service.spec.ts` carries a fast `process.hrtime.bigint()` assertion that the service itself adds no meaningful overhead (this stays as an always-on regression guard, since it would catch an extra round-trip or an accidental scan appearing later). **Measured against real PostgreSQL 16** by the gated suite `apps/api/test/perf/inbound-call.perf-spec.ts` (`pnpm --filter @moshimoshi/api test:perf`, skipped unless `PERF_DATABASE_URL` is set, run against a scratch `moshimoshi_perf` database): **p50 = 1.49 ms, p95 = 1.65 ms, max = 2.73 ms over 200 calls** — roughly 30× inside the 50 ms database budget. The assertion is on p95 rather than every sample so a single GC pause on a loaded machine cannot fail the run while a genuine per-query regression still does. Running this suite also executes the Spec 004 migration against a real server, which validates the SQL that `prisma generate` alone cannot. The 300 ms normative budget (RF-6, RF-14) is additionally covered end to end by the Task 11 e2e suite.

- [x] **Task 6: Implement Call Routing and Unassigned/Inactive Number Rejection**
  - **Covers**: RF-8, RF-11
  - **Scope**: In `InboundCallService.handleInitiatedCall`, if the destination number does not belong to any user, or belongs to a user with `is_active = false`, issue Telnyx Call Control reject command (`POST /v2/calls/{call_control_id}/actions/reject`) with cause `USER_BUSY` or `CALL_REJECTED`. Do not notify the user.
  - **Estimated Time**: 20 min
  - **Done when**: Calling an unassigned or inactive virtual number issues a Telnyx reject action and records no active ringing call.
  - **Implementation**: A private `reject()` refuses at the signalling level and logs server-side. Cause is `CALL_REJECTED` when no user owns the destination and `USER_BUSY` when the owner exists but is not active. No `Call` row is written, so the user is never notified. The Telnyx call goes through `TelnyxCallControlService.rejectCall`, which is best-effort (it never throws and never lets an upstream outage turn into a retry storm). 15 unit tests plus two e2e tests asserting the exact reject payload and that no record exists.

- [x] **Task 7: Implement Call Hangup / Termination Handler with Status Immutability**
  - **Covers**: RF-10
  - **Scope**: In `InboundCallService.handleHangupCall`, look up `Call` by `telnyx_call_control_id`. Compute `duration_seconds = (ended_at - started_at)`. Update `ended_at` and `duration_seconds`. If existing `final_status` is already a terminal status (e.g., `'BLOCKED_PREFIX'`), do NOT overwrite `final_status`. Otherwise set `final_status = 'COMPLETED'`.
  - **Estimated Time**: 25 min
  - **Done when**: Hangup webhook updates duration; call previously marked `'BLOCKED_PREFIX'` retains its status without being overwritten by generic hangup events.
  - **Implementation**: `handleHangupCall` always records the end instant and duration, but only sets `COMPLETED` when `final_status` is not in `TERMINAL_CALL_STATUSES` — otherwise a call blocked at signalling would be relabelled as a normal completed call and the history would forget why it was blocked. A duplicate hangup is a no-op (guarded on `ended_at` already being set), so a redelivered event cannot skew the duration. `handleAnsweredCall` is an explicit no-op: the ringing record already exists and no state transition applies yet, but keeping the dispatcher total means an unexpected event never leaves a hole. 15 unit tests plus three e2e tests (closes a live call, preserves `BLOCKED_PREFIX`, duplicate is a no-op).

- [x] **Task 8: Implement Telnyx Call Control Webhook Controller Endpoint**
  - **Covers**: RF-3, RF-6, RF-7, RF-14, RF-16
  - **Scope**: In `apps/api/src/modules/telephony/telephony-webhook.controller.ts`, expose `POST /webhooks/telnyx/call-control` protected by `TelnyxWebhookGuard`. Route events to `InboundCallService`. Always respond with HTTP 200 within 300ms.
  - **Estimated Time**: 20 min
  - **Done when**: Controller processes `call.initiated` and `call.hangup` webhooks, returns HTTP 200 within 150ms, and updates database records.
  - **Implementation**: `apps/api/src/modules/telephony/telephony-webhook.controller.ts`. **Always** answers 200 once the signature is valid — a non-2xx would make Telnyx retry, so a malformed, unsupported, or failed event is acknowledged rather than inviting a retry storm. Ingestion is awaited before acknowledging, keeping the observed round trip inside the budget. Ingestion failures are logged server-side and answered with the generic Spanish `No se pudo procesar el evento.`, never an internal detail (RF-17). The controller is `@ApiExcludeController()` because it is a machine-to-machine sink, not part of the client API. 6 unit tests plus 17 e2e tests.

- [x] **Task 9: Implement User Call History REST API & Ownership Guard**
  - **Covers**: RF-15, RF-17
  - **Scope**: In `CallController`, implement `GET /calls` protected by `JwtAuthGuard`. Filter calls strictly by `user_id = req.user.userId`. Return localized Spanish status labels while preserving internal English values. Never return calls belonging to other users.
  - **Estimated Time**: 25 min
  - **Done when**: Authenticated user sees only their own calls; unauthorized requests return 401; cross-user ID parameters are ignored.
  - **Implementation**: `apps/api/src/modules/telephony/call.controller.ts` (`GET /calls`, `JwtAuthGuard`) over `CallHistoryService.listForUser`. The scope comes **only** from the verified token — the endpoint takes no filter parameter at all, so there is no request-controlled input that could widen the result set to another account (RF-15). `toCallHistoryItem` returns both the internal English `status` and the Spanish `statusLabel`, so telemetry keeps the canonical value while the UI never re-derives copy. Labels come from the single shared `callStatusLabel` in `@moshimoshi/shared`, so a status cannot be translated two different ways across the two apps (Constitution §7 / AGENTS 2.7). 3 controller + 6 service unit tests plus three e2e tests (401 without a token, only own calls newest-first, `?userId=` ignored).

- [x] **Task 10: Implement Mobile Call History UI Screen (CallHistoryScreen.tsx)**
  - **Covers**: RF-12, RF-13, RF-17
  - **Scope**: In `apps/mobile/src/screens/call/CallHistoryScreen.tsx`, build a React Native call list using `FlatList`. Render call items with E.164 formatted number, relative timestamp, duration formatted as `mm:ss`, and localized Spanish status badges (`Llamada completada`, `Prefijo bloqueado`, `Llamada silenciada`, `Robocall bloqueado`, `Contestada`). Implement pull-to-refresh and empty-state view.
  - **Estimated Time**: 30 min
  - **Done when**: Call history list renders accurately on mobile, displays color-coded Spanish status badges, and refreshes data on pull gesture.
  - **Implementation**: `apps/mobile/src/screens/call/CallHistoryScreen.tsx` (FlatList, `RefreshControl`, empty state, colour-coded badges) with `apps/mobile/src/api/calls.ts` (`fetchCallHistory`, bearer-authenticated, envelope-unwrapping) and `apps/mobile/src/screens/call/formatCallTime.ts` (`Hoy` / `Ayer` / `dd mmm` relative labels). Badge colour is keyed on the **internal English status**, never the Spanish copy, so a translated label can never change the semantics a colour conveys. Duration uses the shared `formatCallDuration`, and a live call (`endedAt === null`) shows `En curso` instead of a misleading `00:00`. Errors surface the API's own Spanish message with a retry affordance and never a stack trace (RF-17). The screen is a viewer: it never decides a call's outcome. 17 new mobile tests (client, formatter, and component). **Wired into navigation** as an `AppNavigator` route reachable from a "Ver historial de llamadas" link on the RF-22 placeholder, which keeps that placeholder as the landing point pending its own specification instead of letting the history displace it. `AppNavigator.spec.tsx` walks the real sign-in → dashboard → history → back flow and asserts the history is requested with the access token and no user id.

- [x] **Task 11: Automated Unit and Integration Test Suite for Spec 004**  - **Covers**: RF-1 through RF-17
  - **Scope**: Implement `apps/api/test/telephony/inbound-call.e2e-spec.ts` and React Native component test for `CallHistoryScreen`. Test virtual number assignment, webhook signature validation, <300ms ingestion latency, duplicate deduplication, unassigned number rejection, terminal status immutability, and UI rendering.
  - **Estimated Time**: 30 min
  - **Done when**: Test suite passes with 100% green coverage for all Spec 004 requirements.
  - **Implementation**: `apps/api/test/telephony/inbound-call-ingestion.e2e-spec.ts` — 17 e2e tests over the real HTTP stack with `rawBody` enabled and the **real** guard, plus `apps/mobile/src/screens/call/CallHistoryScreen.spec.tsx`. An Ed25519 key pair is generated per run and its public half installed before the app is built (`test/support/telnyx-webhook-key.ts`), so a valid signature genuinely verifies rather than being stubbed. Only PostgreSQL (`InMemoryPrisma`, extended with the pool owner and a `Call` delegate that reproduces the `P2002` unique index) and the Telnyx Call Control API (a fake capturing rejects) are replaced. Covers signature rejection (unsigned, tampered, stale), ingestion and idempotency, anonymous origin, unassigned/inactive rejection, hangup immutability, and history ownership. **Naming deviation**: the file is `inbound-call-ingestion.e2e-spec.ts`, not the literal `inbound-call.e2e-spec.ts`, to match the spec directory. Full suite green: **369 api unit + 62 api e2e + 109 mobile + 31 shared**, with typecheck, lint, and `nest build` clean across all packages.
---

### Amendment (2026-10-31): history filters, search and detail

- **Covers**: RF-18 through RF-24.
- **Scope**: five history chips (Todas, Bloqueadas, Atendidas, Transcritas, Buzón), a text search over the origin number and the screening transcript (two characters minimum, accent- and case-insensitive, AND with the chip), and a call detail screen that shows the transcript and hosts the reporting action of Spec 023.
- **Done when**: each chip narrows the list to its group, the search matches a transcript fragment, the list stays reverse-chronological, and the detail is reachable from every row.
- **Note**: the search reads Screening.full_transcript, which is unindexed; a trigram index is the next step if history volume grows.
- **Implementation**: backend `GET /calls?category=&q=` and `GET /calls/:id` over `CallHistoryService`
  (`listForUser`, `detailForUser`), with the shared `matchesHistoryCategory`, `matchesHistoryQuery` and
  `normalizeSearchText` doing the matching in the service — Postgres has no `unaccent` extension here, and a
  bounded per-user history makes reading once and filtering identical to the client's own rule. Mobile
  `CallHistoryScreen` sends the active chip and the settled query (300 ms debounce, only from two
  characters), names the filter in its empty state (RF-24) and opens `CallDetailScreen` from a row;
  `AppNavigator` holds the open call id, unwinds it on Android back, and clears it on sign-out.
