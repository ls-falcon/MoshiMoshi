# Tasks: Spec 007 — User-Defined Prefix Blocking

Execution plan for managing user-defined phone prefix blocklists across PostgreSQL and SQLite, enforcing subsumption logic, mobile management screen, and executing zero-latency string matching (<300ms backend, <5ms local) at call signaling.

---

### Task Dependency Graph

```
Task 1 (Prisma BlockedPrefix Schema) ──┬──► Task 3 (Subsumption & Validation Logic) ──► Task 4 (Backend CRUD Service) ──► Task 8 (Prefix Controller) ──┐
Task 2 (Mobile SQLite Schema) ────────┘                                                                                ▲                         │
                                      ┌──► Task 6 (Backend Signaling Filter) ──► Task 7 (Immutable Status Logger) ─────┤                         ▼
                                      │                                                                                │                   Task 11 (E2E Tests)
Task 5 (Mobile SQLite Sync Service) ──┴──► Task 9 (Mobile Offline SQLite Matcher) ─────────────────────────────────────┼──► Task 10 (Prefixes UI) ┘
```

---

- [ ] **Task 1: Create Prisma Migration for BlockedPrefix Model in PostgreSQL**
  - **Covers**: RF-1, RF-13, RF-19
  - **Scope**: In `apps/api/prisma/schema.prisma`, create `BlockedPrefix` model (`prefix_id` [PK], `user_id` [FK], `country_code` [string, 2 chars], `prefix` [string], `is_default` [boolean, default false], `is_active` [boolean, default true], `created_at`). Add compound unique constraint and index on `[user_id, country_code, prefix]`. Run `prisma migrate dev`.
  - **Estimated Time**: 20 min
  - **Done when**: Migration generates PostgreSQL table with proper indexes and unique constraints.

- [ ] **Task 2: Define Mobile SQLite Schema for LOCAL_BLOCKED_PREFIX**
  - **Covers**: RF-13, RF-18, RF-19
  - **Scope**: In `apps/mobile/src/services/database/schema.ts`, implement table definition for `LOCAL_BLOCKED_PREFIX` (`prefix_id` INTEGER PRIMARY KEY, `country_code` TEXT, `prefix` TEXT, `is_default` INTEGER, `is_active` INTEGER). Add explicit index `CREATE INDEX idx_local_prefix ON LOCAL_BLOCKED_PREFIX (country_code, prefix);`.
  - **Estimated Time**: 20 min
  - **Done when**: SQLite database initializes on mobile with `LOCAL_BLOCKED_PREFIX` table and indexed lookup columns.

- [ ] **Task 3: Implement Prefix Validation and Subsumption Logic in Shared Package**
  - **Covers**: RF-1, RF-2, RF-3, RF-4, RF-6, RF-7, RF-8
  - **Scope**: In `packages/shared/src/phone/prefix-matcher.ts`, implement `validatePrefixInput(countryCode, prefixDigits)`. Require >= 1 digit after country code. Implement `resolvePrefixSubsumption(existingPrefixes, newPrefix)`: reject duplicate prefixes; reject narrower prefix if shorter prefix exists; return IDs of subsumed narrower prefixes if a broader prefix is added.
  - **Estimated Time**: 25 min
  - **Done when**: Unit tests verify 0 digits after country code throws error, registering `+5114` when `+511` exists throws redundant error, and registering `+511` replaces `+5114`.

- [ ] **Task 4: Implement Backend BlockedPrefix CRUD Management Service**
  - **Covers**: RF-1, RF-6, RF-7, RF-8, RF-14
  - **Scope**: Create `BlockedPrefixService` in `apps/api/src/modules/filtering/services/blocked-prefix.service.ts`. Implement `addPrefix`, `listPrefixes`, and `deletePrefix`. When adding a broader prefix, atomically delete/deactivate subsumed longer prefixes in the transaction.
  - **Estimated Time**: 25 min
  - **Done when**: Adding prefix validates inputs, handles subsumption in PostgreSQL, and returns updated list of active user prefixes.

- [ ] **Task 5: Implement Mobile SQLite Local Prefix Sync Service**
  - **Covers**: RF-13, RF-14
  - **Scope**: In `apps/mobile/src/services/sync/prefix-sync.service.ts`, implement `syncBlockedPrefixes()`. Fetch active prefixes from backend and perform an atomic transaction in `expo-sqlite` updating `LOCAL_BLOCKED_PREFIX`.
  - **Estimated Time**: 25 min
  - **Done when**: Local SQLite database updates to mirror backend prefixes; offline reads return identical active prefixes.

- [ ] **Task 6: Implement Inbound Signaling Prefix Filter Engine (<300ms Budget, No Regex)**
  - **Covers**: RF-5, RF-9, RF-10, RF-18
  - **Scope**: In `apps/api/src/modules/filtering/services/signaling-prefix-filter.service.ts`, fetch active prefixes for recipient user (cached in memory / fast indexed query). Compare incoming caller E.164 using plain `startsWith` string matching against `+{countryCode}{prefix}`. If matched, immediately return a Telnyx reject action before answering the call. Total filter time must be < 50ms.
  - **Estimated Time**: 25 min
  - **Done when**: Benchmark test verifies string matching against 500 prefixes completes in < 2ms without regular expressions; matched call triggers signaling rejection.

- [ ] **Task 7: Implement Call Record Terminal Logger with Immutable 'BLOCKED_PREFIX' Status**
  - **Covers**: RF-11, RF-12, RF-20
  - **Scope**: When a prefix matches, update/create the `Call` record with `final_status = 'BLOCKED_PREFIX'`, duration 0, and log the matched prefix ID. Suppress all push notifications, phone ringing, and audio channels. Mark status immutable against subsequent Telnyx hangup webhooks. Present as `'Prefijo bloqueado'` in Spanish UI views.
  - **Estimated Time**: 20 min
  - **Done when**: Matched call is recorded with `final_status = 'BLOCKED_PREFIX'`; zero notifications sent to client; subsequent hangup webhooks preserve the status.

- [ ] **Task 8: Implement Blocked Prefix REST Controller Endpoints**
  - **Covers**: RF-1, RF-14, RF-20
  - **Scope**: In `apps/api/src/modules/filtering/blocked-prefix.controller.ts`, expose `GET /prefixes`, `POST /prefixes`, and `DELETE /prefixes/:id` protected by `JwtAuthGuard`. Validate DTOs with `class-validator` and return localized Spanish validation messages.
  - **Estimated Time**: 20 min
  - **Done when**: Authenticated user can create, read, and delete prefixes over HTTPS; unauthorized access returns 401.

- [ ] **Task 9: Implement Mobile Offline Prefix Matching Service (<5ms SQLite Evaluation)**
  - **Covers**: RF-5, RF-18
  - **Scope**: In `apps/mobile/src/services/filtering/local-prefix-filter.ts`, execute indexed query against `LOCAL_BLOCKED_PREFIX` using `SELECT 1 FROM LOCAL_BLOCKED_PREFIX WHERE :callerNumber LIKE prefix || '%' AND is_active = 1 LIMIT 1`. Ensure query completes in < 5ms.
  - **Estimated Time**: 25 min
  - **Done when**: Offline SQLite query identifies blocked prefix in < 3ms on device test runner.

- [ ] **Task 10: Implement Mobile Blocked Prefixes UI Screen (BlockedPrefixesScreen.tsx)**
  - **Covers**: RF-15, RF-16, RF-17, RF-20
  - **Scope**: In `apps/mobile/src/screens/settings/BlockedPrefixesScreen.tsx`, create a management UI showing active prefixes grouped by country. Implement an "Añadir prefijo" modal dialog with country dropdown (flag + code) and numeric prefix input. Support swipe-to-delete or remove button, synchronizing changes to both local SQLite and backend PostgreSQL.
  - **Estimated Time**: 30 min
  - **Done when**: User can view prefix list on mobile, add a new prefix via validated modal, and delete a prefix with instant local & remote synchronization.

- [ ] **Task 11: Automated Unit and Integration Test Suite for Spec 007**
  - **Covers**: RF-1 through RF-20
  - **Scope**: Create `apps/api/test/filtering/prefix-blocking.e2e-spec.ts` and React Native component test for `BlockedPrefixesScreen`. Test country code prefix validation, subsumption logic, backend <300ms signaling drop, status immutability, dual-layer sync with SQLite, and UI interaction.
  - **Estimated Time**: 30 min
  - **Done when**: 100% of test assertions pass green for all Spec 007 criteria.
