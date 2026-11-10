# AGENTS.md — MoshiMoshi App

This document sets forth the architecture, security, database design, technology stack, development workflow, and coding convention guidelines that **every AI agent must strictly follow** when generating, modifying, or refactoring code in this project.

---

## 1. Project Overview

The system is a cloud-supported mobile solution designed for real-time **SPAM, scam, and telemarketing call interception, detection, and filtering**, integrated with a real-time **Virtual Assistant for Pre-screening (Screening)** using Speech-to-Text (STT) and Text-to-Speech (TTS).

* **Telnyx Virtual Phone Numbers:** Users **do not** use their personal mobile numbers directly to receive calls. Instead, each user is assigned a virtual phone number provisioned through **Telnyx** to receive incoming calls, enabling cloud-based pre-screening, live AI interaction, and intelligent forwarding.
* **Mobile App:** Android app built with **Expo (prebuild + development client)**, presenting calls through a self-managed Android `ConnectionService` and driving the screening surface. The whitelist/blacklist decision is made at the carrier leg by the backend over keyed membership hashes; the device does not evaluate calls. Android is the only target: distribution is limited to the Play Store and direct APKs. iOS is explicitly out of scope (see §10).
* **Backend:** REST API & WebSockets server built with **NestJS** and PostgreSQL (AWS RDS) behind an **AWS Application Load Balancer (ALB)**.
* **Telephony & Voice:** Telnyx Call Control API (no media streaming: audio stays at the carrier), STT and TTS services.
* **Local Storage:** SQLite (`expo-sqlite`) on the mobile device for the raw personal lists, the keyed-sync outbox, and the local exception/profile mirror. Raw lists never leave the device; the backend holds only keyed hashes.

---

## 2. Critical Architecture & Privacy Rules (CRITICAL)

Any proposed or generated code must strictly respect these architectural boundaries:

1. **Telnyx Provisioned Virtual Numbers:**
   * Incoming calls are received on a dedicated **Telnyx virtual phone number** assigned to the user (`telnyx_number`), rather than their personal SIM mobile number.
   * Telephony workflows, webhooks, and AI screening evaluate calls directed to this assigned Telnyx number before executing actions (allow, block, screen, or forward).

2. **Contact Privacy (Whitelist):**
   * **NEVER** upload the user's phone contact list, contact names, or raw Whitelist entries to the Backend / RDS.
   * The raw Whitelist and the contact agenda reside **exclusively** in the local `SQLite` database of the mobile device.
   * The device may sync a **keyed, non-reversible hash of each whitelisted number** so the backend can answer whether an incoming number is whitelisted without holding the list. Raw numbers, names, and any form from which the entries could be reconstructed are never stored server-side.
   * The device stores the raw Whitelist only for editing and for deriving the keyed delta; it does **not** evaluate the list at call time. The backend evaluates the keyed membership at signalling and is the only filter. The hashed membership form is the only permitted server-side artifact, never the list itself.

3. **Blacklist Storage:**
   * Raw custom Blacklist entries are never uploaded. The Blacklist is saved on the mobile device (`SQLite`), and the backend may hold only the same **keyed, non-reversible hash** of each blocked number, so blacklisted calls can be rejected at signalling even when the device is unreachable.
   * The central database must never contain a table of plaintext blocked numbers, and the stored hashes must not allow reconstructing the list.

4. **Secret Management and Telnyx API Keys:**
   * The **Master Telnyx API Key** is stored exclusively in the Backend environment variables (`.env` / AWS Secrets Manager / `@nestjs/config`).
   * **NEVER** hardcode or send the Master API Key to the mobile application.
   * The mobile app requests short-lived **ephemeral communication tokens** from the Backend for WebRTC / SIP / WebSocket connections.

5. **Authentication and Security:**
   * The user password **must** hashed (Argon2id) in the `password_hash` column.
   * The JWT token is used for authorization in HTTP REST API requests (`JwtAuthGuard`). Access Tokens must be short-lived and stored locally in secure device storage (`expo-secure-store`).
   * Access Tokens are short-lived and renewed with a **rotating refresh token** persisted in `RefreshToken`. Only its hash is stored. Every renewal revokes the presented token and issues a new one, so a replayed token is detectable and logout is revocable server-side.

6. **Phone Number Normalization:**
   * Always normalize entered phone numbers (both Telnyx virtual numbers and destination personal numbers) to **E.164 format** (e.g., `+51999999999`) before any storage or string comparison in both SQLite and PostgreSQL.
   * The canonical E.164 normalization helper lives in `@moshimoshi/shared` and must be the single implementation used by both the mobile app and the backend. Duplicating the logic in either app is a violation.

7. **Shared Contract Package:**
   * All cross-platform types, interfaces, enums, constants, and pure functions shared by the mobile app and the backend **must** live in `packages/shared` (`@moshimoshi/shared`).
   * `@moshimoshi/shared` is consumed as **TypeScript source** (no build step). It must have zero dependencies on NestJS, React Native, or any framework, and must contain no database entity classes, no DTO decorators, and no side effects.
   * Never define the same shared contract twice in `apps/mobile` and `apps/api`.

---

## 3. Technology Stack

### Mobile Stack (Frontend / Mobile)

| Tool | Purpose |
|---|---|
| Expo (prebuild + development client) | Android app shell, managed native build pipeline, custom native modules via Expo Modules API |
| Kotlin (Expo Module) | Self-managed `ConnectionService` and Telecom call presentation for app calls |
| React Native / Native UI | Mobile user interface, call logs, virtual number settings, and screening transcript viewer |
| `expo-sqlite` | Local database for the raw lists, the keyed-sync outbox, and the exception/profile mirror |
| `expo-secure-store` | Secure local token storage (`EncryptedSharedPreferences` equivalent) |
| `@react-native-firebase/messaging` (FCM) | Push notifications: incoming-call alerts for whitelisted numbers (RF-23) and voicemail summaries (RF-34, RF-35). `google-services.json` is required in `apps/mobile` |
| Telnyx Mobile SDK / WebRTC | WebRTC audio streaming for live AI screening interactions |
| Axios | HTTP client for REST API communication |

### Backend Stack (NestJS)

| Tool | Purpose |
|---|---|
| NestJS (Node.js & TypeScript) | Modular REST API framework & WebSockets gateway |
| Passport.js + JWT (`@nestjs/jwt`) | Stateless authentication & ephemeral token issuing |
| Prisma | ORM for PostgreSQL database, end-to-end typed |
| PostgreSQL 16 (AWS RDS) | Central database for intelligence, CDRs, and reputation scores |
| Prisma Migrations | Versioned database schema migrations |
| Class-validator & Class-transformer | Input validation & DTO transformations |
| `@nestjs/schedule` | Cron jobs: temporary-exception restore (§7) and any periodic maintenance |
| `@nestjs/swagger` | Auto-generated OpenAPI API documentation |
| Telnyx Node SDK & WebSockets (`@nestjs/websockets`) | Telephony gateway, call forwarding, WebSockets audio stream, STT/TTS |

### Monorepo Tooling

| Tool | Purpose |
|---|---|
| pnpm workspaces | Workspace root resolving `apps/*` and `packages/*` |
| `nodeLinker: hoisted` (`pnpm-workspace.yaml`) | Required for React Native: Metro and Gradle autolinking do not resolve symlinked `node_modules`. pnpm 11 ignores structural keys in `.npmrc` (only auth is read from it), so the setting must live here |
| `expo/metro-config` (`getDefaultConfig`) | Wires Metro to watch the workspace root and resolve hoisted modules from `apps/mobile` |
| Jest | Unit and integration tests in every package: `apps/api`, `apps/mobile`, `packages/shared` (§6 of `constitution.md`) |

### Infrastructure

| Component | Role |
|---|---|
| AWS ALB (Application Load Balancer) | Cloud reverse proxy, SSL termination (AWS ACM), WebSocket routing, and health checks |
| AWS Certificate Manager (ACM) | Free, auto-renewed SSL/TLS certificates for HTTPS and WSS |
| Docker Compose | MVP local development environment |
| PostgreSQL 16 (RDS / Local) | Primary relational database |
| pgAdmin (optional) | DB inspection & management |

---

## 4. Docker Compose Services

- `api` — NestJS application (Node.js runtime), port `8080` (exposed directly for local testing)
- `postgres` — PostgreSQL 16 database, port `5432`
- `pgadmin` — Optional database GUI, port `5050`

*(AWS ALB is used in cloud staging/production environments instead of a local proxy container).*

---

## 5. Central Database Schema (PostgreSQL / RDS)

Backend tables and fields must strictly adhere to the names and types defined below:

* **`User`**: `user_id` (PK, int), `telnyx_number` (UK, string - assigned virtual number), `destination_personal_number` (UK, string - personal device destination number), `email` (string), `first_name` (string, NOT NULL, default `""` - captured at registration and editable via `PATCH /users/me` per Spec 011), `last_name` (string, NOT NULL, default `""` - same lifecycle as `first_name`), `password_hash` (string), `created_at` (datetime), `is_active` (boolean), `fcm_token` (string, nullable - the single device's Firebase Cloud Messaging registration token; `NULL` means the device never registered, which is what makes a takeover offer undeliverable per Spec 009 RF-16). The empty-string default exists only so the columns could be added to a populated table; the DTOs reject blank names, so a stored `""` is a pre-migration account and never a value produced by registration or profile update.
* **`RefreshToken`**: `token_id` (PK, int), `user_id` (FK, int), `token_hash` (string), `expires_at` (datetime), `revoked_at` (datetime, nullable), `created_at` (datetime).

  Only the hash of the refresh token is stored. Rotation: issuing a new access token also issues a new refresh token and revokes the presented one, so a replayed refresh token is detectable and logout is revocable server-side.
* **`FilteringConfig`**: `config_id` (PK, int), `user_id` (FK, int, 1:1), `profile_status` (ENUM: `'AVAILABLE'`, `'BUSY'`, `'STRICT'`), `temp_exception_active` (boolean), `exception_expires_at` (datetime, nullable), `exception_started_at` (datetime, nullable), `exception_mode` (ENUM, nullable: `'DIRECT_RING'`, `'BASIC_SCREENING'`), `profile_status_before` (ENUM, nullable), `updated_at` (datetime).

  The three profiles are the user's availability (Spec 022): `AVAILABLE` screens and offers, `BUSY` offers only a name match, `STRICT` hands unknown calls to the mailbox without the assistant. The exception columns hold the temporary window (Spec 020); `profile_status_before` is the snapshot a restore returns to, and is cleared back to `NULL` when it is restored. The `silence_filter_*` columns were dropped from Postgres with the VAD pipeline (Spec 005 / migration `20261030000000_availability_profiles`).
* **`BlockedPrefix`**: `prefix_id` (PK, int), `user_id` (FK, int, 1:N), `country_code` (string, ISO 3166-1 alpha-2, e.g. `PE`), `prefix` (string), `is_default` (boolean), `is_active` (boolean).

  A prefix is always scoped to a country, so the UI must ask for the country and the prefix together, and the two together form the match key. Matching is a plain `startsWith` on the E.164 string after the country code, never a regular expression: `BlockedPrefix` declares `prefix` as a UK string, and a regex adds a ReDoS surface for no functional gain.
* **`ListMembership`**: `membership_id` (PK, int), `user_id` (FK, int), `list_type` (ENUM: `'ALLOW'`, `'BLOCK'`), `number_hash` (string), `created_at` (datetime).

  The only server-side artifact of the personal allow/block lists: one row per listed number, written when the device syncs a change and removed when the entry is deleted. `(user_id, number_hash)` is unique, which is what makes a number belong to at most one list. The hash is keyed with a per-user key derived from a backend-held secret, so a database dump alone reveals no numbers and the list cannot be reconstructed; raw numbers, names and contact data are never stored here. Evaluation is a single indexed equality lookup on `(user_id, number_hash)` within the 300 ms signalling budget.
* **`PhoneNumber`**: `phone_number_id` (PK, int), `phone_number` (UK, string), `category` (ENUM: `'SPAM'`, `'TELEMARKETING'`, `'DEBT_COLLECTION'`, `'PHISHING_SCAM'`, `'OFFICIAL_ENTITY'`, `'VERIFIED_SAFE'`, `'UNIDENTIFIED'`), `total_reports` (int), `risk_score` (int), `carrier` (string), `line_type` (string), `last_reported_at` (datetime).
* **`Report`**: `report_id` (PK, int), `user_id` (FK, int), `phone_number_id` (FK, int), `reported_category` (string), `comment` (string), `reported_at` (datetime).
* **`VirtualNumberPool`**: `number_id` (PK, int), `phone_number` (UK, string), `is_assigned` (boolean), `assigned_at` (datetime, nullable), `assigned_to_user_id` (FK, int, nullable, UK), `created_at` (datetime).

  The pre-allocated inventory a verified user's `telnyx_number` is drawn from. `assigned_to_user_id` is unique so a user holds at most one number and a number at most one owner (Spec 004 RF-2); `User.telnyx_number` remains the authoritative routing link, and the two are written in the same transaction.
* **`Call`**: `call_id` (PK, int), `user_id` (FK, int), `telnyx_call_control_id` (UK, string), `origin_number` (string), `started_at` (datetime), `ended_at` (datetime, nullable), `duration_seconds` (int, default 0), `final_status` (string), `calculated_risk_level` (int, default 0), `robocall_confidence` (float, nullable).

  `telnyx_call_control_id` is the Telnyx Call Control session identifier. Every Telnyx webhook (call events, STT frames, recording availability, transfer commands) carries it, so it is the only reliable join key between an inbound webhook and a `Call` row. Correlating by timestamp plus origin number is rejected. Its unique index is what makes duplicate webhook delivery idempotent (Spec 004 RF-7). `final_status` holds English internal values; `ended_at` is null while the call is live and is set by the hangup handler, which must never overwrite an already-terminal status (Spec 004 RF-10). `robocall_confidence` carries the carrier's deepfake `score` when a verdict arrived, and stays null when none did — a phantom-silence call or a caller hangup — which keeps "never scored" distinct from "scored and cleared as human" (Spec 006).
* **`Screening`**: `screening_id` (PK, int), `call_id` (FK, int, 1:1), `tts_user_response` (string, the assistant's prompt text), `full_transcript` (string), `name_match` (string, nullable: `'MATCH' | 'MISMATCH' | 'UNKNOWN'`), `deepfake_result` (string, nullable: `'real' | 'fake' | 'silence_timeout'`), `deepfake_score` (float, nullable: 0–1), `deepfake_consistency` (float, nullable: 0–100), `created_at` (datetime).

  The three `deepfake_*` columns hold the carrier's one verdict per answered call (Spec 006). They are nullable because a call may be screened with detection disabled or before the verdict arrives; `silence_timeout` pairs with `NULL` score and consistency, exactly as the vendor reports it.
* **`Voicemail`**: `voicemail_id` (PK, int), `call_id` (FK, int, 1:1), `transcript_text` (string), `duration_seconds` (int), `download_status` (string: `'PENDING_DOWNLOAD' | 'AVAILABLE'`), `recording_id` (string, nullable - provider recording identity), `recording_url` (string, nullable - provider copy, cleared once the device confirms the download), `downloaded_at` (datetime, nullable), `recorded_at` (datetime).

  The cloud copy of the audio is temporary by design (Spec 019 RF-10): it exists only until the device confirms the download, then `recording_url` is cleared and the provider copy is deleted. Deleting the voicemail removes the row, so the transcript goes with the audio (RF-16). When a download fails the row keeps `PENDING_DOWNLOAD` and the cloud copy, which is what lets the inbox show the retry state.

---

## 6. Local Database Schema (SQLite / Mobile App)

The device database stores the following entities. All tables are created and queried through `expo-sqlite`. None of them decides a call: the lists are the editing and keyed-sync source, and the exception/profile rows are the local mirror used by the screens and the retry.

* **`LOCAL_WHITELIST`**: `whitelist_id` (PK), `phone_number` (UK, Indexed), `created_at`, `display_name` (string, nullable).
* **`LOCAL_BLACKLIST`**: `block_id` (PK), `phone_number` (UK, Indexed), `block_reason`, `blocked_at`, `display_name` (string, nullable).

  `display_name` is the device contact name shown next to a listed number. It is written from the agenda at import or by a background refresh, never synced, and never sent to the API; the cloud only ever receives the keyed hash.

  The user's "Contactos Permitidos". An imported contact is copied here, so removing the contact from the agenda does not remove the entry. A number appears in at most one of the two lists. The raw number never leaves the device: the app derives its HMAC-SHA256 under a per-user key (HKDF from the backend secret) and syncs only that hash. The backend evaluates the keyed membership at signalling; the device does not.
  **Development aid:** `DISABLE_PERSONAL_LISTS=true` in the API bypasses both lists so another feature can be tested in isolation. It disables a security control and must not be set in a deployed environment.
* **`PENDING_LIST_SYNC`**: `pending_id` (PK), `user_id`, `phone_number`, `list_type`, `action` (`ADD`/`REMOVE`), `created_at`.

  The durable outbox for list changes made while offline; it is drained when connectivity returns, and its rows contain raw numbers because they never leave the device database.
* **`LOCAL_BLOCKED_PREFIX`**: `prefix_id` (PK), `country_code` (string, ISO 3166-1 alpha-2), `prefix` (UK, Indexed), `is_default`, `is_active`.

  A prefix is always scoped to a country, matching Postgres in §5. The device stores the rules for editing and sync; matching runs in the backend at signalling with the shared helper (plain `startsWith` after the country code, never a regular expression).
* **`LOCAL_FILTER_EXCEPTION`**: `exception_id` (PK), `profile_status_effective` (ENUM), `exception_mode` (ENUM: `'DIRECT_RING'`, `'BASIC_SCREENING'`), `profile_status_before` (ENUM), `exception_started_at` (datetime), `exception_expires_at` (datetime, Indexed), `synced_at`.

  The table retains two legacy `silence_filter_*` columns for installs created before Spec 022; nothing reads or writes them for a decision, and new code must not start.

  Carries the relaxed value and the snapshot so the screen can show and later restore the window without a network round trip. The device does **not** evaluate it for routing: the backend copy is what relaxes the carrier leg, and while `synced_at` is null the screen reports that the cloud mirror is pending. The row is deleted at expiry or cancel.
* **`LOCAL_AVAILABILITY_PROFILE`**: `profile_id` (PK, fixed to 1), `profile` (ENUM: `'AVAILABLE'`, `'BUSY'`, `'STRICT'`), `synced_at`.

  The profile the device shows and mirrors. Routing follows the backend copy; the local row survives a restart and is retried when connectivity returns.

**Not part of the schema, deliberately:** `LOCAL_CALL_LOG` (history is cloud-only), `CONTACT_AGENDA` (the contact import writes straight to the whitelist), `REPUTATION_CACHE` (reputation is evaluated in the backend) and `CUSTOM_PROFILE` (Spec 022 RF-16 is deferred).

---

## 7. Temporary Exception Lifecycle

A temporary exception allows calls to bypass filtering for a limited time (for example, to receive an expected important call). It relaxes the filtering configuration for a fixed duration (`exception_expires_at`) and automatically reverts to the previous (normal) configuration when that duration expires.

**Ownership is hybrid (Spec 020).** The **device owns the timer and the UI**: it starts the window, shows the remaining time, cancels it, and enforces it locally with its own clock. The **backend records the same window** so cloud routing to the Telnyx virtual number relaxes too; without that mirror the cloud would still screen the call before it could reach the phone. For the cloud side, Postgres is the single source of truth. No Redis, cache, or in-memory TTL owns this lifecycle: a Redis key expiry is silent and fires no callback, so it cannot revert a row on its own, and an eviction under `maxmemory` could end an exception early, which is the wrong failure direction for a call filter.

**Two modes.** `DIRECT_RING` lets unknown numbers reach the device without the assistant; `BASIC_SCREENING` runs the assistant but never blocks, and the user still decides. In both modes the personal blacklist still rejects and blocked prefixes are bypassed. The mode is stored on the exception row and mirrored to the device.

**Start of exception** (device UI → authenticated backend call, then `TemporaryExceptionService.activate`):
1. Read the current `FilteringConfig`.
2. Snapshot `profile_status` into `profile_status_before`.
3. Set `profile_status = 'AVAILABLE'` and `exception_mode` to the chosen mode.
4. Set `temp_exception_active = true` and `exception_expires_at` to the requested instant.
5. Push `LOCAL_FILTER_EXCEPTION` to the device with the same values and a fresh `synced_at`, so the two copies agree.

The device writes `LOCAL_FILTER_EXCEPTION` immediately, even if the backend call fails, so the screen shows the window at once and the mirror can be retried. The carrier relaxes only after the mirror succeeds; the status screen reports when cloud relaxation is still pending.

**Renewal:** activating an exception while one is already active re-snapshots the `*_before` columns from the current relaxed values, which would destroy the original snapshot. Re-activation while an exception is live must therefore only replace `exception_mode` and `exception_expires_at` and must leave both `*_before` columns untouched.

**Restore** (cron, `@nestjs/schedule`, every 60 seconds for the cloud copy, and the device clock for the local copy): selects rows where `temp_exception_active = true AND exception_expires_at <= NOW()`, copies `profile_status_before` into `profile_status`, then sets `temp_exception_active = false`, clears `exception_expires_at`, clears `exception_mode`, and NULLs `profile_status_before`. It must run in a transaction and be idempotent, so a second run over the same row is a no-op. The device deletes its `LOCAL_FILTER_EXCEPTION` row at expiry or on cancel and notifies the user that normal filtering is back.

**Read paths must not trust the boolean alone.** `temp_exception_active = true` is only meaningful while `exception_expires_at > NOW()`. Any read that returns the effective configuration treats the exception as expired when the timestamp has passed, even if the cron has not yet run. This keeps behaviour correct for up to 60 seconds past expiry, and correct indefinitely if the cron is down.

**Offline behaviour:** the device keeps the window in `LOCAL_FILTER_EXCEPTION`, shows it with its own clock, and retries the mirror. It does **not** evaluate the exception for call routing; until the mirror succeeds, cloud-routed calls remain normally filtered, and the status screen states that.

**Calls in progress are unaffected** when the window starts, expires or is cancelled.

---

## 8. Latency Budgets

Two budgets govern the call pipeline, and they are measured over different spans. Conflating them produces impossible criteria.

**Normative filter — 300 ms.** From inbound signalling to a decided routing action: prefix match, whitelist verdict, blacklist match, cached reputation. It is evaluated at the carrier leg by the backend (§11.12); there is no device-side evaluation. It must complete in under 300 ms.

**Silence windows — 5 s answer, 10 s phantom, after answer.** There is no VAD stage and no captured media stream: silence is inferred from the assistant's transcription and, as a cloud safety net, from Telnyx `silence_timeout` (15 s, Spec 005). None of it is counted against the 300 ms budget, because all of it happens after the call is answered and the assistant has spoken.

**Live screening transcription — 1.5 s end-to-end.** From the caller beginning to speak to the text rendered on the user's screen. This is the single number for the STT → transport → render pipeline; the "2 seconds" figure appearing elsewhere in the formal requirements is superseded by this one.

**List lookups — inside the 300 ms budget.** The backend answers whitelist/blacklist membership with one indexed equality lookup on `(user_id, number_hash)`. There is no 5 ms device path, because the device does not evaluate calls.

---

## 9. Development Order

1. **NestJS Backend Setup:** Prisma migrations, PostgreSQL schema, DTOs with `class-validator`, global `ValidationPipe`, and Passport JWT authentication.
2. **Telnyx Number Provisioning & Webhook Module:** NestJS controller/service to assign Telnyx virtual numbers, handle Call Control API webhooks, and issue ephemeral tokens.
3. **Local Mobile Database Setup:** `expo-sqlite` schema creation with explicit indexes on `phone_number`.
4. **Native Call Presentation:** the self-managed Android `ConnectionService` and Telecom presenter for app calls (Spec 014). There is no `CallScreeningService` and no device-side filtering by decision.
5. **Community Reputation API:** Implement `PhoneNumber` lookups and `Report` submission endpoints with risk score algorithms.
6. **Live AI Screening Engine:** Implement `@nestjs/websockets` Gateway (configured for ALB WebSocket timeouts), Telnyx STT transcription stream handler, and Telnyx TTS response dispatch.
7. **Local Sync Engine:** keyed personal-list delta and outbox, prefix/exception/profile mirrors, and voicemail audio downloads.
8. **Mobile UI Implementation:** Call log history, screening transcript viewer, virtual number management, personal allow/block and prefix managers, voicemail inbox/player, and report dialogs.
9. **Resilience & Offline Fallback:** Ensure zero crash/hang behavior when network is lost during incoming call evaluation.
10. **Infrastructure & Cloud Deployment:** Configure AWS ALB target groups, ACM SSL certificates, Docker Compose local setup, and Swagger API docs via `@nestjs/swagger`.

---

## 10. Future Scaling Path

- **iOS Support:** Play Store / Android APK only for the MVP. An iOS release would require a `CallDirectoryExtension`, `CoreData` or `GRDB` local storage, and App Store distribution. Out of scope.
- **Redis:** Low-latency caching layer for central number reputation lookups and NestJS `@keyv/redis` / BullMQ queues. Explicitly not the owner of any state transition: see §7 for why a Redis TTL cannot revert the temporary exception.
- **Kafka / BullMQ:** Asynchronous queue processing for incoming telephony webhooks and report risk scoring.
- **PgBouncer:** PostgreSQL connection pooling for high-concurrency spikes.
- **PostgreSQL Read Replicas:** Scale heavy analytics and query operations.
- **Observability:** Centralized logging (Winston/Pino), Prometheus metrics (`nestjs-prometheus`), and OpenTelemetry tracing.
- **Kubernetes (K8s):** Microservices orchestration and horizontal auto-scaling behind AWS ALB.

*These are NOT part of the MVP. Keep infrastructure simple.*

---

## 11. Key Rules for AI Agents

1. **Telnyx Virtual Number Routing:** Incoming calls are routed through the user's assigned Telnyx virtual number (`telnyx_number`), not directly through their personal mobile number.
2. **Strict Contact Privacy:** Never upload raw user contacts (Whitelist), contact names, or raw blacklist entries to the cloud. Only keyed, non-reversible hashes of the listed numbers may be synced for signalling-time membership evaluation; the raw lists remain local.
3. **Indexed List Queries:** Any query by `phone_number` in the mobile app must use the explicit index, so list management and keyed-delta derivation stay fast. This is a management path, not a call-evaluation path.
4. **Never Expose Master Telnyx Keys:** Keep keys in backend `.env` / AWS Secrets Manager; issue short-lived ephemeral tokens to client apps.
5. **Error Handling and Resilience:** The device keeps the raw lists, the sync outbox and the exception/profile mirror in SQLite so editing and retry work without a network. It does not evaluate calls. If the API is unreachable, the carrier leg cannot be told to allow or block, so routing falls back to the backend's last known state; the screens show any pending list/exception/profile mirror explicitly.
6. **Form and Input Validation:** Always validate NestJS DTOs using `class-validator` and `class-transformer` with a global `ValidationPipe`. Always normalize phone numbers to E.164 format (e.g., `+51999999999`).
7. **Naming and Style Conventions:**
   * Backend Entity / Module names: PascalCase (e.g., `FilteringConfig`, `BlockedPrefix`).
   * Backend DB column names: `snake_case` (e.g., `password_hash`, `telnyx_number`).
   * NestJS file names: kebab-case (e.g., `filtering-config.entity.ts`, `telephony-webhook.controller.ts`).
   * SQLite table names: UPPER_SNAKE_CASE (e.g., `CONTACT_AGENDA`, `LOCAL_BLACKLIST`).
8. **DTOs in Backend:** Always use strict DTOs in NestJS controllers, validate incoming requests, and return standard API response payloads (`{ statusCode, data, message }`).
9. **MVP Infrastructure Only:** No Redis, BullMQ, Kafka, or K8s until explicitly requested.
10. **Monorepo Discipline:** No additional build orchestrator (Nx, Turborepo) unless explicitly requested. The workspace root hosts only shared scripts, never application dependencies. Every package must expose the same script names (`dev`, `build`, `test`, `typecheck`, `lint`) so `pnpm -r` works as the only orchestration needed.
11. **Android-Only Native Work:** Native call work is an Expo Module (Kotlin) under `apps/mobile`, autolinked; today it is the self-managed `ConnectionService` and Telecom presenter. There is no `CallScreeningService` and no device-side call filtering by decision. Do not hand-maintain a committed `android/` directory; regenerate it with `npx expo prebuild` from `app.json` and config plugins. FCM follows the same rule: `google-services.json` is wired through a config plugin, never hand-edited into the generated Gradle project.
12. **Filter Precedence:** the backend evaluates the personal lists (keyed HMAC membership), the blocked prefixes, the reputation and the availability profile against the Telnyx virtual number and is the only filter; it blocks, allows or screens at signalling before anything reaches the device. The device stores the raw lists for editing and sync and evaluates nothing at call time. There is no native `CallScreeningService` and none will be added: a blacklisted or whitelisted number is decided entirely on the carrier leg.
13. **Normative Filter Only:** the normative filter (prefix, whitelist, blacklist, cached reputation) must decide in under 300 ms. There is no Voice Activity Detection stage: the media stream that fed it was removed with Specs 005/006, and silence is now inferred from the assistant's transcription after answer (Spec 005) plus the carrier's `silence_timeout`. Treating silence handling as part of the 300 ms gate is a contradiction.
14. **Review Before Commit:** finish the change and run the gates, then stop and present `git status` and the diff for review. Do not run `git add` or `git commit` until the user explicitly asks. Never stage `anti-slop/`, which is local-only.
15. **Design Direction:** the mobile UI follows `DESIGN.md` at the repository root: DM Sans, the violet token palette, Lucide icons, hairline cards and the approved light-only theme. Screens import `Text` and `TextInput` from `src/components/AppText.tsx` and `src/components/AppTextInput.tsx` so the family is applied. No emoji as icons, no decorative orbs, no placeholder copy such as `TBD`.

---

## 12. Repository Structure

The project is a **pnpm workspaces monorepo**. A polyrepo was rejected because a shared-contract change would require two commits, two PRs, and a temporary version skew between the mobile app and the API.

```
moshimoshi/
├─ apps/
│  ├─ mobile/          # Expo app (app.json, metro.config.js, modules/, src/)
│  └─ api/             # NestJS app (src/, prisma/)
├─ packages/
│  └─ shared/          # @moshimoshi/shared, consumed as TypeScript source
├─ pnpm-workspace.yaml # packages: apps/*, packages/* + nodeLinker: hoisted
├─ .npmrc              # auth keys only; pnpm 11 ignores structural settings here
└─ package.json        # orchestrator scripts only, no application deps
```

### Shared Package Contract

`packages/shared/package.json` points `main` and `types` at `src/index.ts`. It is **not compiled**: Metro and `tsc` both consume the TypeScript sources directly, so a contract edit is reflected in both apps immediately with no watch task and no build ordering.

Restrictions on `packages/shared`:
* Zero framework dependencies (no NestJS, no React Native, no Expo).
* No Prisma models, no `class-validator` decorators, no I/O, no side effects.
* Exports only: types, interfaces, enums, constants, and pure functions (notably E.164 normalization and API response envelopes).

Both apps resolve it through workspace linking: `apps/api/tsconfig.json` maps `@moshimoshi/shared` to `../../packages/shared/src/index.ts`; `apps/mobile/metro.config.js` sets `watchFolders` to the workspace root and adds the root `node_modules` to `resolver.nodeModulesPaths`.

### CI/CD

Two independent GitHub Actions workflows with path filters, no task-graph orchestrator:
* `mobile.yml` — triggers on `apps/mobile/**` and `packages/shared/**`; runs `lint`, `typecheck`, `test`, then an EAS Android build in a second job that depends on the first.
* `api.yml` — triggers on `apps/api/**` and `packages/shared/**`; runs `lint`, `typecheck`, `test`, `build`, plus a separate `perf` job.

A PR that touches `packages/shared` intentionally triggers both pipelines. That is the concrete benefit of the monorepo here, and it requires no extra tooling.

Three details that are load-bearing rather than incidental:

* **The EAS build is skipped when `EXPO_TOKEN` is absent.** The secret is unavailable to pull requests from forks, so a fork PR stays green instead of failing on a missing credential. Set the secret to enable the build; the workflow does not pretend to build when it cannot.
* **`mobile.yml` runs `lint`, which the original wording omitted.** The `react-hooks` rules have already caught a real defect (a `setState`-in-effect render cascade) that no unit test can see, so the gate is kept.
* **The ingestion benchmark runs in its own `perf` job with a real PostgreSQL 16 service.** It is the only gate needing a live database: every other API test substitutes `InMemoryPrisma`. Timing sensitivity is isolated so it can never destabilise the correctness gates. Locally, `./scripts/setup-local-db.ps1 -Perf` provisions the equivalent scratch database and prints the `PERF_DATABASE_URL` to export.

---

## 13. Spec-Driven Workflow

`constitution.md` §5 forbids implementing behaviour that is not defined in the *active specification*. The active specification is produced with the **spec-generator** skill (§14), which defines the template, the EARS notation, and the interview process.

* Location and naming are fixed by the skill: `docs/specs/NNN-<name-in-kebab-case>/spec.md`, where `NNN` is the next available three-digit number.
* **Language is English**, per `constitution.md` §8. The skill defaults to the language of the constitution, so no override is needed. Specs are English like every other repository document; Spanish is reserved for user-facing UI strings, client error messages, and thesis material authored outside this repository.
* The spec describes **WHAT** and **WHY** only. Tech stack, architecture, filenames, data schemas, and algorithms belong to the implementation plan, not the spec.
* Acceptance criteria are written in **EARS notation** and numbered `RF-1`, `RF-2`, …. They must be verifiable: if no test can prove it, it is not a requirement.
* Every spec carries an **Out of Scope** section. Unknown decisions are flagged `[NEEDS CLARIFICATION]` rather than filled with an invented default.
* A task is ready to implement only when its acceptance criteria are written and unambiguous, and the user has approved the spec.
* If a required architectural or business decision is missing, stop and ask. Do not invent defaults to unblock the task.

**Relationship to `AGENTS.md`.** `AGENTS.md` and `constitution.md` are constraints, not the active specification. When the two disagree with the spec, the spec is the newer decision and `AGENTS.md` must be updated in the same change.

---

## 14. Available Skills

Skills are specialized instruction files located in `.agents/skills/`. Load the relevant skill(s) at the start of any task that matches its domain.

| Skill | File | When to Load |
|-------|------|---------------|
| **nestjs-best-practices** | `.agents/skills/nestjs-best-practices/SKILL.md` | Any backend work: modules, controllers, services, DTOs, dependency injection, architecture and performance review |
| **jwt-security** | `.agents/skills/jwt-security/SKILL.md` | Any auth work: Passport JWT strategies, guards, token issuance and validation, secure storage, security review |
| **expo-module** | `.agents/skills/expo-module/SKILL.md` | Writing Expo native modules and views in Kotlin (the self-managed call presenter), Expo Modules API, autolinking, config plugins |
| **expo-dev-client** | `.agents/skills/expo-dev-client/SKILL.md` | Building and distributing the development client, native build pipeline, EAS Android builds |
| **vercel-react-native-skills** | `.agents/skills/vercel-react-native-skills/SKILL.md` | React Native / Expo UI: components, list performance (call log history), animations, native module consumption |
| **spec-generator** | `.agents/skills/spec-generator/SKILL.md` | Creating, reviewing, or revising a sprint spec in `docs/specs/`: requirements interview, EARS notation, out-of-scope section |

### Skill Usage Flow

1. **Planning phase** — Load the relevant skill(s) before designing the plan. The skill's guidance may influence architectural decisions, naming conventions, and implementation patterns.
2. **Implementation phase** — Keep the skill loaded during coding to reference patterns, validation rules, security constraints, and style guidance.
3. **Review phase** — Cross-check the implementation against the skill's checklists (e.g., NestJS validation, security validation, query latency checklist).

### Skill Integration Rules for AI Agents

1. **Load before planning** — Always load the relevant skill(s) at the start of a new feature or domain task, before writing any code or plan.
2. **One skill per domain** — Load only skills relevant to the current task. For full-stack work, load both frontend and backend skills as needed.
3. **Follow > override** — Skill guidance takes precedence over generic patterns.
4. **Respect existing conventions** — Maintain consistency with established project patterns and database schemas.
5. **Reference in plans** — When presenting a plan, explicitly note which skills were consulted.