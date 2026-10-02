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

- [ ] **Task 1: Create Prisma Migration for Virtual Numbers and Call Records**
  - **Covers**: RF-1, RF-2, RF-3, RF-5, RF-7, RF-10
  - **Scope**: In `apps/api/prisma/schema.prisma`, create `VirtualNumberInventory` (`number_id` [PK], `phone_number` [UK, string], `is_assigned` [boolean], `assigned_to_user_id` [FK, nullable, UK]). Define `Call` entity (`call_id` [PK], `user_id` [FK], `telnyx_call_control_id` [UK, string], `origin_number` [string], `started_at` [datetime], `ended_at` [datetime, nullable], `duration_seconds` [int, default 0], `final_status` [string], `calculated_risk_level` [int, default 0]). Run `prisma migrate dev`.
  - **Estimated Time**: 25 min
  - **Done when**: Migration generates PostgreSQL tables with unique constraints on `telnyx_call_control_id` and 1:1 relation between `User` and `telnyx_number`.

- [ ] **Task 2: Implement Virtual Number Inventory Pool Allocation Service**
  - **Covers**: RF-1, RF-2
  - **Scope**: Create `VirtualNumberService` in `apps/api/src/modules/telephony/services/virtual-number.service.ts`. Provide `assignVirtualNumberToUser(userId: number)` that finds an unassigned inventory number, locks the row in a transaction, updates `is_assigned = true`, and links it to `User.telnyx_number`. Prevent allocating more than one number per user.
  - **Estimated Time**: 25 min
  - **Done when**: Unit test confirms atomic assignment of an available virtual number to a user; duplicate assignment throws conflict; empty pool throws a descriptive error.

- [ ] **Task 3: Implement Telnyx Webhook Signature Verification Guard**
  - **Covers**: RF-16
  - **Scope**: Implement `TelnyxWebhookGuard` in `apps/api/src/modules/telephony/guards/telnyx-webhook.guard.ts`. Extract `telnyx-signature-ed25519` and `telnyx-timestamp` headers. Verify cryptographic signature against request raw body using Telnyx public key configured in environment variables.
  - **Estimated Time**: 25 min
  - **Done when**: Guard passes webhooks with valid cryptographic signatures; rejects forged or tampered webhooks with 401 Unauthorized.

- [ ] **Task 4: Implement Inbound Webhook Parser and E.164 Normalizer**
  - **Covers**: RF-3, RF-4
  - **Scope**: Create `CallEventParserService` in `apps/api/src/modules/telephony/services/call-event-parser.service.ts`. Parse Telnyx Call Control event types (`call.initiated`, `call.answered`, `call.hangup`). Extract `call_control_id`, `from`, `to`, and start time. Normalize `from` to E.164 using `@moshimoshi/shared`. Handle private/anonymous origin numbers as `'ANONYMOUS'`.
  - **Estimated Time**: 20 min
  - **Done when**: Parses incoming webhook payload accurately, extracting clean E.164 origin numbers and `telnyx_call_control_id`.

- [ ] **Task 5: Implement Inbound Call Ingestion Service with <300ms Budget and Idempotency**
  - **Covers**: RF-5, RF-6, RF-7, RF-9, RF-14
  - **Scope**: Create `InboundCallService` in `apps/api/src/modules/telephony/services/inbound-call.service.ts`. Check if `telnyx_call_control_id` already exists. If yes, return existing record (idempotent duplicate). If no, find recipient user by `telnyx_number`, create `Call` record with `started_at = NOW()`, `final_status = 'RINGING'`. Ensure database transaction completes in <50ms (well under the 300ms total budget).
  - **Estimated Time**: 25 min
  - **Done when**: Benchmark test confirms call record creation completes in under 50ms in PostgreSQL; duplicate webhook delivery does not insert duplicate rows.

- [ ] **Task 6: Implement Call Routing and Unassigned/Inactive Number Rejection**
  - **Covers**: RF-8, RF-11
  - **Scope**: In `InboundCallService.handleInitiatedCall`, if the destination number does not belong to any user, or belongs to a user with `is_active = false`, issue Telnyx Call Control reject command (`POST /v2/calls/{call_control_id}/actions/reject`) with cause `USER_BUSY` or `CALL_REJECTED`. Do not notify the user.
  - **Estimated Time**: 20 min
  - **Done when**: Calling an unassigned or inactive virtual number issues a Telnyx reject action and records no active ringing call.

- [ ] **Task 7: Implement Call Hangup / Termination Handler with Status Immutability**
  - **Covers**: RF-10
  - **Scope**: In `InboundCallService.handleHangupCall`, look up `Call` by `telnyx_call_control_id`. Compute `duration_seconds = (ended_at - started_at)`. Update `ended_at` and `duration_seconds`. If existing `final_status` is already a terminal status (e.g., `'BLOCKED_PREFIX'`), do NOT overwrite `final_status`. Otherwise set `final_status = 'COMPLETED'`.
  - **Estimated Time**: 25 min
  - **Done when**: Hangup webhook updates duration; call previously marked `'BLOCKED_PREFIX'` retains its status without being overwritten by generic hangup events.

- [ ] **Task 8: Implement Telnyx Call Control Webhook Controller Endpoint**
  - **Covers**: RF-3, RF-6, RF-7, RF-14, RF-16
  - **Scope**: In `apps/api/src/modules/telephony/telephony-webhook.controller.ts`, expose `POST /webhooks/telnyx/call-control` protected by `TelnyxWebhookGuard`. Route events to `InboundCallService`. Always respond with HTTP 200 within 300ms.
  - **Estimated Time**: 20 min
  - **Done when**: Controller processes `call.initiated` and `call.hangup` webhooks, returns HTTP 200 within 150ms, and updates database records.

- [ ] **Task 9: Implement User Call History REST API & Ownership Guard**
  - **Covers**: RF-15, RF-17
  - **Scope**: In `CallController`, implement `GET /calls` protected by `JwtAuthGuard`. Filter calls strictly by `user_id = req.user.userId`. Return localized Spanish status labels while preserving internal English values. Never return calls belonging to other users.
  - **Estimated Time**: 25 min
  - **Done when**: Authenticated user sees only their own calls; unauthorized requests return 401; cross-user ID parameters are ignored.

- [ ] **Task 10: Implement Mobile Call History UI Screen (CallHistoryScreen.tsx)**
  - **Covers**: RF-12, RF-13, RF-17
  - **Scope**: In `apps/mobile/src/screens/call/CallHistoryScreen.tsx`, build a React Native call list using `FlatList`. Render call items with E.164 formatted number, relative timestamp, duration formatted as `mm:ss`, and localized Spanish status badges (`Llamada completada`, `Prefijo bloqueado`, `Llamada silenciosa`, `Robocall bloqueado`, `Contestada`). Implement pull-to-refresh and empty-state view.
  - **Estimated Time**: 30 min
  - **Done when**: Call history list renders accurately on mobile, displays color-coded Spanish status badges, and refreshes data on pull gesture.

- [ ] **Task 11: Automated Unit and Integration Test Suite for Spec 004**
  - **Covers**: RF-1 through RF-17
  - **Scope**: Implement `apps/api/test/telephony/inbound-call.e2e-spec.ts` and React Native component test for `CallHistoryScreen`. Test virtual number assignment, webhook signature validation, <300ms ingestion latency, duplicate deduplication, unassigned number rejection, terminal status immutability, and UI rendering.
  - **Estimated Time**: 30 min
  - **Done when**: Test suite passes with 100% green coverage for all Spec 004 requirements.
