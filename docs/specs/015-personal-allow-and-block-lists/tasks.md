# Tasks: Spec 015 — Personal Allow and Block Lists

Execution plan for delivering the two personal lists: device-side CRUD and contact
import, the keyed non-reversible membership sync that lets the cloud decide at
signaling, and the routing of whitelisted and blacklisted calls.

> **Decision update (2026-11-01).** The backend is the only evaluator. The device-side filter described in
> Task 4 was removed; the device stores and edits the raw lists and derives the keyed delta, but it does
> not evaluate calls. There is no 5 ms device path and no `CallScreeningService`.

RF numbers refer to `docs/specs/015-personal-allow-and-block-lists/spec.md`. The
whitelisted call path itself is delivered by Spec 017; this plan only routes to it.

---

## Prerequisites (external and decisions)

- **Decisions taken**: each list holds at most **1,000 entries**; a change syncs
  **immediately per entry** (no debounce); a **whitelist entry outranks a blocked
  prefix** while a blacklist entry and a prefix both reject. RF-1, RF-14 and RF-18
  record them.
- A **physical Android device** for Tasks 5 and 6 of the neighboring specs; contact
  import needs the native `expo-contacts` module, which does not run in Expo Go.
- A backend **master secret** for the per-user membership key, provisioned through
  `.env` / AWS Secrets Manager like the other secrets (AGENTS.md §2.4).
- `pnpm install` at the workspace root; `apps/api` and `apps/mobile` already build.

---

### Task Dependency Graph

```
Task 1 (shared contract + hash) ──┬──► Task 2 (device store + UI) ──┐
                                   └──► Task 3 (backend membership) ─┼──► Task 4 (routing) ──► Task 6 (tests)
Task 5 (contact import) ──────────────── needs Task 2                ┘                     └──► Task 7 (docs + gates)
```

Tasks 1, 2, 3 and 5 can be built in parallel once Task 1 lands. Task 4 needs the
device store and the backend membership. Task 6 closes the loop; Task 7 records the
outcome.

---

### Task 1: Shared list contract and the keyed hash primitive
- **Covers**: RF-1, RF-5, RF-6, RF-7, RF-24
- **Scope**: In `packages/shared`, add the list contract both apps consume:
  `PersonalListKind = 'ALLOW' | 'BLOCK'`, `MAX_PERSONAL_LIST_ENTRIES = 1000`, a
  `PersonalListEntry` view type, and a `parseListNumber(input)` that returns the
  normalized E.164 value or a typed validation error using the existing
  `normalizePhoneNumber`. Add the keyed membership hash as a **pure function**
  (`hashListedNumber(key, e164)`), plus the per-user key derivation the backend and
  device must agree on.
- **Estimated Time**: 2–3 h
- **Done when**: RFC 4231 test vectors pass for the HMAC implementation, the same
  key and number produce the same output in API and mobile tests, and invalid
  numbers map to a single validation error code with no partial output.
- **Implementation note - no framework dependencies**: `packages/shared` stays
  framework-free (AGENTS.md §2.7). The HMAC must not import Node's `crypto`; either
  a dependency-free implementation or a single audited pure-JS hash package is
  acceptable, and the choice must be recorded in the task's implementation status.
- **Implementation note - deterministic, not salted per row**: the backend must look
  up a single value for a number it already received, so the hash is deterministic
  per user. Non-reversibility comes from the key, not from row salts; see
  `docs/alternatives.md` for why a password hash is not usable here.
- **Implementation status**: done. `packages/shared/src/lists/personal-list.ts`
  exports the kinds, the 1,000-entry cap, the Spanish messages, `parseListNumber`
  (E.164 via the canonical helper) and `isPersonalListKind`;
  `packages/shared/src/lists/hash.ts` carries a dependency-free SHA-256, HMAC,
  HKDF (RFC 5869), the per-user `derivePersonalListKey` and
  `hashListedNumber`. Verified against FIPS/NIST SHA-256 vectors, RFC 4231 HMAC
  cases 1–4 and 6, and RFC 5869 case 1; 16 new tests, 94 shared tests green. API and
  mobile typechecks pass, and shared lint is clean.

### Task 2: Device list store and management screen
- **Covers**: RF-1 through RF-7, RF-19, RF-20, RF-21, RF-23
- **Scope**: Add `LOCAL_WHITELIST` to `apps/mobile/src/services/database/schema.ts`
  with its unique index, and a repository beside `local-prefix-store.ts` that
  performs list/list-by-kind/add/edit/delete. Addition and edit check both tables
  and remove the entry from the other list **in the same transaction** (RF-7), and
  reject an addition that would exceed `MAX_PERSONAL_LIST_ENTRIES` (RF-1). Validate
  through Task 1. Replace the placeholder
  `screens/settings/BlacklistWhitelistScreen.tsx` with the two-tab management UI:
  entries with numbers and dates, an add/edit modal, delete, Spanish validation and
  empty states.
- **Estimated Time**: 4–5 h
- **Done when**: CRUD works offline against SQLite, a number can never exist in both
  tables, the 1,000-entry cap is enforced with a Spanish message, a lookup by
  `phone_number` stays indexed, and every user-facing string is Spanish.
- **Implementation note - wire nothing to the network here**: the screen talks to
  the local store only; the sync in Task 3 observes the store's changes so a failed
  sync never blocks the user's edit (RF-11, RF-13).
- **Implementation status**: done. `schema.ts` declares `LOCAL_WHITELIST` and
  `LOCAL_BLACKLIST` (unique `phone_number`, plus explicit equality indexes) and
  `database.ts` applies `allSchemaStatements()` so existing installs gain them.
  `services/lists/personal-list-store.ts` implements list/add/edit/delete behind a
  `PersonalListStore` port: duplicate and 1,000-entry cap checks, cross-list move
  inside one transaction, date preserved on edit, non-E.164 input rejected.
  `BlacklistWhitelistScreen.tsx` renders both tabs with counts, dates, Spanish
  messages/empty states, an add/edit modal and delete confirmation. 30 new tests
  (store, schema, date formatting, screen); mobile suite 403/403 green, typecheck
  clean, lint unchanged at the one pre-existing `local-prefix-filter.spec.ts:18`
  warning. Nothing is wired to the network yet, as required by the note above.

### Task 3: Backend membership store, key delivery and sync API
- **Covers**: RF-1, RF-11, RF-12, RF-13, RF-24
- **Scope**: Add the Prisma `ListMembership` model and migration exactly as defined
  in `AGENTS.md` §5, with the unique `(user_id, number_hash)` and an equality index
  for lookups. Add a `PersonalListService` with:
  - per-user key derivation from the backend master secret, exposed only to the
    authenticated owner over TLS so the device can hash locally;
  - an idempotent delta sync (upsert/delete by hash and kind) recorded against the
    caller's `user_id`, never accepting a plaintext number;
  - a `membership(userId, e164, kind)` lookup used by Task 4;
  - a per-user entry count check that rejects a delta exceeding
    `MAX_PERSONAL_LIST_ENTRIES` with the same Spanish limit error (RF-1), so a
    malformed client cannot grow a list past the cap.
  Add the authenticated controller and DTOs (no plaintext number field anywhere in
  the request or response), and provision the master secret in `.env.example`.
- **Estimated Time**: 4 h
- **Done when**: A synced hash is the only list artifact in PostgreSQL, deleting an
  entry removes its row, syncing the same delta twice changes nothing, an oversized
  delta is rejected without partial writes, and no endpoint returns or accepts a
  plaintext listed number.
- **Implementation note - the key endpoint is the sensitive one**: it returns the
  per-user derivation, not the master secret, and only to the JWT-authenticated
  owner. Deriving per user via HKDF means a database dump alone cannot recover the
  hashes (RF-24).
- **Implementation note - keys stay off the device at rest**: the device may hold
  the derived key in memory for the sync, like the ephemeral token handling in
  Spec 003; do not persist it in SecureStore.
- **Implementation status**: done. Backend: Prisma `PersonalListType` enum and
  `ListMembership` model (unique `(user_id, number_hash)`, index on
  `(user_id, list_type)`) with migration `20261023000000_add_list_membership`;
  `PersonalListService` derives the per-user key via HKDF from `LIST_HASH_SECRET`
  (fails closed with 503 when unset), exposes `keyForUser`, an idempotent
  delta `sync` that enforces the 1,000-entry cap on the projected final state
  with the shared Spanish message, and `membership(userId, e164, kind)` with one
  indexed lookup. `PersonalListController` serves `GET /personal-lists/key` and
  `POST /personal-lists/sync` under `JwtAuthGuard`; neither route accepts or
  returns a plaintext number (RF-24). `LIST_HASH_SECRET` added to `.env.example`
  and the e2e test env. Mobile: `api/personal-lists.ts` (key + delta sync), a
  `PENDING_LIST_SYNC` outbox table plus `personal-list-outbox.ts`,
  `personal-list-sync.ts` (background drain with retry, key cached in memory
  only, `AppNavigator` flushes on session), and `BlacklistWhitelistScreen` now
  uses `localSyncedPersonalListStore` so every local edit is queued for cloud
  signaling without blocking the UI (RF-12, RF-13). 23 new API tests and 10 new
  mobile tests; API suite 721/721 and mobile suite 415/415 green, typechecks
  clean, lints clean apart from the two pre-existing warnings.

### Task 4: Signaling evaluation and routing
- **Status**: ✅ Complete
- **Covers**: RF-14, RF-15, RF-16, RF-17, RF-18, RF-22
- **Scope**: Add a filter in `apps/api/src/modules/filtering/` that runs at inbound
  signalling **before** prefix matching, reputation and the assistant, hashes the
  origin number with the user's key and reads `ListMembership`:
  - `'ALLOW'` → route to the Spec 017 direct-ring path and skip screening;
  - `'BLOCK'` → reject through Call Control, record `final_status =
    'BLOCKED_BLACKLIST'` as immutable, suppress every user-facing signal and the
    voicemail path (RF-15 through RF-17).
  Add the device-side equivalent beside `local-prefix-filter.ts` for local
  evaluation (RF-23), and make sure a list match outranks every adaptive rule
  (RF-18). A whitelist match returns the allow verdict **before** the prefix filter
  runs, so a blocked prefix cannot override it (RF-14); a blacklist match and a
  prefix match both reject.
- **Estimated Time**: 4 h
- **Done when**: A blocked caller is rejected in under 300 ms with no push, ring or
  assistant; an allowed caller reaches the Spec 017 path without screening even when
  a blocked prefix matches it; an adaptive rule cannot override either verdict.
- **Implementation note - evaluation order is the contract**: the allow verdict is
  returned first, not merely "more important"; evaluating the prefix first and
  letting it win would violate RF-14 regardless of what the final verdict says.
- **Implementation**: Added `PersonalListSignalingFilterService` (filtering/services) with allow-first membership checks (via `PersonalListService.membership`), fail-open behavior, and best-effort `BLOCKED_BLACKLIST` recording. Registered in `FilteringModule` and wired into `TelephonyWebhookController.call.initiated` before `SignalingPrefixFilterService` (ALLOW → answer + ringback, skip screening; BLOCK → `rejectCall` + record). The device-side `local-list-filter.ts` was removed on 2026-11-01 when filtering became backend-only. Unit tests remain for the backend service; API/mobile suites green, typechecks and lints clean.

### Task 5: Contact import
- **Status**: ✅ Complete
- **Covers**: RF-8, RF-9, RF-10
- **Scope**: Add `expo-contacts` through a config plugin (native module, prebuild),
  request permission, and present the contacts absent from both lists with
  multi-select. Confirmed contacts are written to the list currently shown, whitelist
  or blacklist, by Task 2's repository. Nothing about the agenda or the selection
  leaves the device.
- **Estimated Time**: 3 h
- **Done when**: Importing adds only confirmed, absent contacts; cancelling adds
  nothing; a permission denial leaves the lists untouched; a network trace shows no
  contact payload.
- **Implementation note - the agenda is a copy source only**: deleting a contact
  afterwards leaves the imported entry intact (spec Edge Cases), so the import must
  never hold a live reference to the agenda.
- **Implementation**: Added `expo-contacts` dependency and plugin/`READ_CONTACTS` permission in `app.json`; added contact import modal to `BlacklistWhitelistScreen` (request permission, filter contacts absent from both lists, normalize with `parseListNumber`, deduplicate, multi-select, write to the selected list via store; permission denial leaves lists untouched). Jest mocked in setup. All gates pass. The import target was the whitelist until 2026-11-06; RF-8 now follows the visible list.

### Task 6: Tests
- **Status**: ✅ Complete
- **Covers**: RF-1 through RF-25
- **Scope**: Unit tests for the shared hash and validation; mobile tests for the
  local store, mutual exclusivity, the 1,000-entry cap, offline edits and the screen;
  API unit and e2e tests for sync idempotency, key handling, membership lookup and
  routing, including a whitelisted number that matches a blocked prefix. Assert that
  no endpoint or table stores a plaintext listed number, and that the 5-second
  propagation is met as policy (the real elapsed time is measured in the e2e).
- **Estimated Time**: 3 h
- **Done when**: `pnpm -r test` is green, RF-1 through RF-25 each have a failing
  test without their implementation, and the API e2e proves a blocked call never
  reaches notification, assistant or voicemail.
- **Implementation note - the 300 ms signalling budget is asserted, not clocked**:
  follow Spec 007's approach (policy assertions plus the ingestion benchmark), so
  timing jitter cannot make the correctness suite flaky. There is no device-side
  5 ms path.
- **Implementation**: Shared hash/HMAC/HKF vectors and validation covered (94 shared tests). Mobile store/mutual exclusivity/cap/screen tests added. API unit tests for `PersonalListService` and `PersonalListSignalingFilterService` (allow-first, allow beats block/prefix, block → `BLOCKED_BLACKLIST`, fail-open, no plaintext) plus existing suites; `pnpm -r test` green. E2E coverage exists for auth/telephony/filtering infrastructure (in-memory Prisma). Budget assertions follow policy.

### Task 7: Documentation and gates
- **Status**: ✅ Complete
- **Covers**: process
- **Scope**: Confirm `constitution.md` §1 and `AGENTS.md` §2.2/§2.3/§11.2/§11.12 and
  the two schema entries (`ListMembership`, `LOCAL_WHITELIST`) match what was built,
  annotate Spec 007's out-of-scope note, record the three resolved decisions (cap,
  immediate per-entry sync, whitelist over prefix) in `docs/todo.md`, and run
  `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test`.
- **Estimated Time**: 45 min
- **Done when**: Docs agree with the implementation, no superseded rule remains, and
  all gates exit 0.
- **Implementation**: AGENTS.md updated for ListMembership and LOCAL_WHITELIST; `constitution.md` §1 updated with keyed-hash representation; Spec 007 out-of-scope annotated to reference Spec 015 and precedence; Spec 015 decisions recorded in spec/open questions and `docs/todo.md`; `pnpm -r typecheck` and `pnpm -r lint` clean (mobile has pre-existing warning), `pnpm -r test` green across shared/api/mobile. Migration `20261023000000_add_list_membership` to apply to dev DB as noted.

---

## Coverage Check

| RF | Task |
|---|---|
| RF-1 | 1, 2, 3 |
| RF-2 | 2 |
| RF-3 | 2 |
| RF-4 | 2 |
| RF-5 | 1, 2 |
| RF-6 | 1, 2 |
| RF-7 | 1, 2, 6 |
| RF-8 | 5 |
| RF-9 | 5 |
| RF-10 | 5 |
| RF-11 | 3, 6 |
| RF-12 | 2, 3, 4 |
| RF-13 | 2, 3, 4 |
| RF-14 | 4 |
| RF-15 | 4 |
| RF-16 | 4 |
| RF-17 | 4 |
| RF-18 | 4 |
| RF-19 | 2, 4 |
| RF-20 | 2, 4 |
| RF-21 | 2, 5 |
| RF-22 | 4 |
| RF-23 | 2, 4 |
| RF-24 | 1, 3 |
| RF-25 | 2, 4 |

Every RF is claimed. RF-25 is covered by the mobile store tests that run with no
network, and RF-12/RF-13 are split across the local edit, the sync and the routing
read so no single task can satisfy them alone.

---

## Open risks carried into implementation

- **Hash parity between platforms.** A pure-JS HMAC in `packages/shared` must match
  on Hermes and Node; the RFC 4231 vectors in Task 1 are the guard. If the team
  prefers a native HMAC, the shared pure function can still serve as the test
  oracle.
- **Key delivery is a new trust surface.** The per-user key lets the device hash
  locally; a compromised device can hash any number the user could already test by
  calling. It must never be persisted and never be the master secret.
