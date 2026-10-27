# Tasks: Spec 002 — User Authentication

Execution plan for implementing stateless JWT authentication, rotating refresh tokens with reuse detection, account lockout, mobile login UI screen, and secure token lifecycle management.

---

### Task Dependency Graph

```
Task 1 (Prisma RefreshToken Schema) ──► Task 4 (Refresh Token Service) ──┬──► Task 6 (Sign-In Logic) ────► Task 10 (Auth Controller) ──► Task 12 (LoginScreen UI) ──┐
Task 2 (Sign-In DTOs) ────────────────┘                                  ├──► Task 7 (Token Rotation) ──┤                               ▲                     │
Task 3 (Stateless JWT Guard) ────────────────────────────────────────────┼──► Task 8 (Sign-Out Logic) ──┤                               │                     │
Task 5 (Account Lockout Service) ────────────────────────────────────────┘   Task 9 (Inactive Guard) ───┘                               │                     │
Task 11 (Mobile SecureStore Client) ────────────────────────────────────────────────────────────────────────────────────────────────────┴──► Task 13 (E2E Tests)
```

---

- [x] **Task 1: Create Prisma Database Migration for RefreshToken & Lockout Fields**
  - **Covers**: RF-2, RF-6, RF-7, RF-12
  - **Scope**: In `apps/api/prisma/schema.prisma`, define `RefreshToken` entity (`token_id` [PK], `user_id` [FK], `token_hash` [indexed], `expires_at`, `revoked_at`, `created_at`). Add `failed_sign_in_attempts` (int, default 0) and `locked_until` (datetime, nullable) to `User` model. Execute `prisma migrate dev`.
  - **Estimated Time**: 20 min
  - **Done when**: Migration executes cleanly in PostgreSQL, generating typed Prisma models for `RefreshToken` and lockout fields.
  - **Implementation note — schema**: `RefreshToken` was added with `user_id` as an FK to `User` (`onDelete: Cascade`, so deleting an account removes its sessions) and `revoked_at` nullable. Two indexes cover the two read paths: `RefreshToken_user_id_idx` (revoke-all-sessions for RF-7/RF-10) and `RefreshToken_token_hash_idx` (hash lookup on renewal). `token_hash` is indexed, not unique: colliding SHA-256 digests of 256-bit random tokens are not a realisable case, and the canonical schema in `AGENTS.md` §5 marks it a plain string. `User` gained `failed_sign_in_attempts` (Int, default 0) and `locked_until` (DateTime?).
  - **Implementation note — schema drift repaired**: the first `migrate dev` run also emitted `DROP INDEX "VirtualNumberPool_is_assigned_idx"`. That index existed in the database (hand-added in migration `20261001130000_add_virtual_number_pool`) but was absent from `schema.prisma`, so Prisma reconciled the drift by deleting it. Dropping it would regress the compare-and-swap claim path (`RegistrationService.claimNumberAndVerifyUser`). Instead of accepting the drop, the model now declares `@@index([is_assigned])` and the migration was regenerated, so `20261002040651_add_refresh_tokens_and_lockout` contains only the Task 1 changes. This also removed the latent drift that would have resurfaced in later migrations.
  - **Verified**: migration applied cleanly to local PostgreSQL 16 and `prisma generate` produced typed models for `RefreshToken` and both lockout fields; `prisma migrate status` reports the database in sync.

- [x] **Task 2: Define Sign-In and Refresh Token DTOs with Spanish Error Messages**
  - **Covers**: RF-8, RF-21
  - **Scope**: Create `SignInDto` and `RefreshTokenDto` in `apps/api/src/modules/auth/dto/`. Validate email and password inputs with `class-validator`, attaching Spanish error messages for client presentation.
  - **Estimated Time**: 20 min
  - **Done when**: Malformed sign-in payloads fail validation with 400 Bad Request and Spanish messages; valid payloads pass to controllers.
  - **Implementation note — no password policy at sign-in**: `SignInDto` validates `email` (`@IsNotEmpty` + `@IsEmail`) and `password` (`@IsNotEmpty` + `@IsString`) only. Unlike `RegisterUserDto`, it deliberately omits `@MinLength(8)`: sign-in must accept whatever the account was created with, and answering a short password with a policy error would disclose more than the uniform invalid-credentials outcome RF-8 requires.
  - **Implementation note — opaque token shape**: `RefreshTokenDto` validates `refreshToken` as a non-empty string only. The token is 256 random bits (Task 4), so its authenticity is decided by the hash lookup, never its shape.
  - **Tests**: each DTO has a `validate()` suite plus an HTTP probe that pushes the payload through the real `VALIDATION_PIPE_OPTIONS`. They pin the Spanish 400 messages, the rejection of undeclared properties (`isAdmin`/`userId`), and that the validation *messages* never echo the submitted secret (RF-20).

- [x] **Task 3: Implement Stateless JWT Access Token Strategy and JwtAuthGuard**
  - **Covers**: RF-3, RF-4, RF-19
  - **Scope**: Configure `@nestjs/jwt` and Passport `JwtStrategy` in `apps/api/src/modules/auth/strategies/jwt.strategy.ts`. Verify signature and 15-minute expiration statelessly using HMAC-SHA256 or RS256 with 30-second leeway. Implement `JwtAuthGuard` without querying database.
  - **Estimated Time**: 25 min
  - **Done when**: Valid access token passes guard without database query; expired or altered token throws 401 Unauthorized without leaking internal claims.
  - **Implementation note — RF-19 is structural**: `JwtStrategy` injects only `ConfigService`; it has no `PrismaService` dependency. Its integration test compiles a module with no database provider at all, so a database read on this path would fail to resolve rather than pass silently. HS256 is used, matching the secret `AuthService`/`TokenService` sign with; `clockTolerance: 30` provides the RF-1 edge case leeway.
  - **Implementation note — RF-4 is a single generic message**: `JwtAuthGuard.handleRequest` discards Passport's `info` (which distinguishes expired/malformed/missing) and throws one `UnauthorizedException('No autorizado.')`. `JwtStrategy.validate` also rejects any payload whose `tokenType !== 'access'`, so a refresh JWT — signed with the same secret — cannot be replayed as a bearer token.
  - **Implementation note — fail-loud secret**: the strategy constructor throws `JWT_SECRET is not configured` when the variable is absent, matching `AuthService.issueSessionTokens`, so the app never verifies against an empty key.
  - **Tests**: 4 strategy cases (maps access payload, refuses refresh payload, refuses a payload with no type, refuses to construct without a secret) and 7 guard cases over `supertest` (valid, missing, expired, inside the 30 s leeway, altered signature, refresh-as-access, and a no-detail-disclosure assertion).

- [x] **Task 4: Implement Refresh Token Generator, Hasher & Persistence Service**
  - **Covers**: RF-1, RF-2, RF-14, RF-20
  - **Scope**: Create `TokenService` in `apps/api/src/modules/auth/services/token.service.ts`. Generate 256-bit cryptographically random refresh tokens (`crypto.randomBytes(32).toString('hex')`). Store only SHA-256 hash in `RefreshToken.token_hash` with `expires_at = Date.now() + 7 days`. Redact token strings from logs.
  - **Estimated Time**: 25 min
  - **Done when**: Generated refresh token produces 7-day expiration; database stores only 64-character hash; raw token is returned to caller.
  - **Implementation note — opaque, not a JWT**: the refresh token is `randomBytes(32).toString('hex')` (64 hex chars) and carries no claims, so it can only be redeemed through the hash lookup. `generateRefreshToken` returns the `{ token, tokenHash, expiresAt }` triple without persistence; `createRefreshToken(userId, issuanceType)` persists only the hash and returns the raw token to the caller exactly once.
  - **Implementation note — expiry derived from config**: `expires_at` is `now + JWT_REFRESH_TTL` (default 7 days), parsed by an exported `parseDurationToMs` that handles `ms/s/m/h/d` (bare number = seconds) with a fallback, so an unparseable value can never write an `Invalid Date`. `issueAccessToken` signs the 15-minute `tokenType: 'access'` token with the same fail-loud secret policy as `AuthService`.
  - **Implementation note — RF-14 as structured logging**: a `Logger` line records `userId`, `issuanceType` (`sign_in`/`refresh`/`verification`), the persisted row id, and an ISO timestamp. Task 1 defines no session-log table, so the log line is the issuance record; the row id stands in for the token so the log correlates to the session without containing replayable material (RF-20).
  - **Scope note**: `AuthService.issueSessionTokens` (the Spec 001 interim issuer) is intentionally left untouched; Task 6 wires sign-in to `TokenService`.
  - **Tests**: 15 cases covering SHA-256 determinism, 64-hex generation, 7-day and configured expiry under frozen time, hash-only persistence (asserts the serialized create payload does not contain the raw token), the RF-14 log fields, and that no log line contains the raw token (RF-20).

- [x] **Task 5: Implement Failed Sign-In Tracker & 15-Minute Account Lockout Service**
  - **Covers**: RF-12, RF-13
  - **Scope**: Create `AccountLockoutService` in `apps/api/src/modules/auth/services/account-lockout.service.ts`. Track failed attempts. If consecutive failures reach 5, set `User.locked_until = Date.now() + 15 minutes`. Reset counter to 0 upon successful sign-in. Check `locked_until > Date.now()` at start of authentication.
  - **Estimated Time**: 25 min
  - **Done when**: 5th consecutive failure locks account for 15 minutes and returns 429/403 with Spanish lock message; successful sign-in resets counter.
  - **Implementation note — lock is timestamp-derived**: `isLocked`, `remainingLockMs`, and `assertNotLocked` decide from `locked_until` strictly in the future, never a boolean, so an expired lock is ignored even before anything writes to it (the same read rule as the temporary filter exception, `AGENTS.md` §7). `MAX_FAILED_ATTEMPTS = 5` and `LOCKOUT_DURATION_MS = 15 min` are exported constants.
  - **Implementation note — 429 chosen over 403**: `assertNotLocked` throws `TooManyRequestsException` (429), which carries the retry semantics the countdown needs and matches the class already added in Spec 001. `lockoutMessage(remainingMs)` renders the remaining time in Spanish, rounded up to the next whole minute with a one-minute minimum, so an active lock is never reported as ended.
  - **Implementation note — one write per failure**: `registerFailedAttempt` increments the counter and sets `locked_until` in the same `user.update`, so the fifth failure locks without a second round trip and concurrent failures cannot each read the pre-failure count. Below the threshold it writes `locked_until: null`, so a stale timestamp cannot outlive the counter that justified it. `resetFailedAttempts` zeroes both on success (RF-13).
  - **Integration note**: this service is the backend rule only. RF-16's on-screen countdown is Task 12; `remainingLockMs` is exported for the controller (Task 10) to surface it to the client.
  - **Tests**: 15 cases covering the thresholds, future/past/exact-expiry lock detection, the 429 status and Spanish minute countdown, non-negative remaining time, the increment-then-lock progression, re-locking after an expired lock, and the RF-13 reset.

- [x] **Task 6: Implement Core Sign-In Authentication Service Logic**
  - **Covers**: RF-1, RF-8, RF-9, RF-10, RF-13, RF-14
  - **Scope**: Implement `signIn` in `AuthService`. Verify account lock status. Verify password via `PasswordHasherService`. If invalid, increment failure counter and return generic 401. If valid, check `is_active` (throw 403 if inactive) and `is_verified` (throw 403 unverified if false). Issue 15m access token and 7d refresh token. Record session issuance log.
  - **Estimated Time**: 30 min
  - **Done when**: Correct credentials for verified active user return tokens; invalid credentials return generic 401; unverified account returns phone verification error.
  - **Implementation note — lock gate before the hash**: `signIn` calls `AccountLockoutService.assertNotLocked` before `PasswordHasherService.verifyPassword`, so a locked account is refused without spending Argon2id work and without revealing whether the password was correct (RF-12 edge case). The unknown-email path still compares against the `TIMING_EQUALIZER_HASH`, and no failure is recorded for it because there is no account to lock.
  - **Implementation note — the threshold failure is a 429**: an ordinary mismatch registers the failure and throws the uniform 401. When `registerFailedAttempt` returns a `locked_until`, the failure that reached the threshold instead throws `TooManyRequestsException` with `lockoutMessage(...)`, so the client can start the RF-16 countdown immediately rather than being surprised by a 429 on the next attempt. This reconciles Task 6's "generic 401 for invalid" with Task 5's "5th failure returns 429".
  - **Implementation note — issuance and ordering**: the three account-state checks keep the `validateCredentials` order (password → `is_verified` → `is_active`, unverified message winning when both apply), and only after them does it reset the failure counter (RF-13). Tokens come from `TokenService` — `issueAccessToken` for the 15-minute access token and `createRefreshToken(userId, 'sign_in')` for the persisted 7-day refresh token, whose RF-14 log line records the account id, timestamp, and `sign_in` type. `issueSessionTokens` remains the Spec 001 interim issuer and is untouched.
  - **Tests**: 19 cases covering issuance and envelope shape, the subject passed to `TokenService`, the `sign_in` issuance tag, counter reset on success, uniform 401 for wrong password and unknown email, timing-equalizer hashing, failure recording (and non-recording for unknown emails), no tokens on invalid, the 403 unverified and 403 inactive branches, unverified-wins precedence, the 429 lock gate running before the hash, the 429 threshold failure, and no hash leak in any error.

- [x] **Task 7: Implement Refresh Token Rotation and Reuse Detection Service**
  - **Covers**: RF-5, RF-6, RF-7
  - **Scope**: Implement `refreshSession` in `AuthService`. Look up presented token by hash. If `revoked_at != null`, trigger reuse detection: immediately revoke ALL active refresh tokens for the account (`revoked_at = NOW()`) and throw 401. If valid and unexpired, mark token revoked and issue new access token + new rotating refresh token in a database transaction.
  - **Estimated Time**: 30 min
  - **Done when**: Using a valid refresh token issues a new pair and revokes the old; re-presenting an already revoked token revokes all account sessions and returns 401.
  - **Implementation note — compare-and-swap rotation**: `refreshSession` hashes the presented token and looks the row up by `token_hash`. A row already carrying `revoked_at` is a replay, so every still-active token for the account is revoked via one `updateMany` and the caller gets 401 (RF-7). For a live token, the claim is a conditional `updateMany` (`where: { token_id, revoked_at: null }`) inside `prisma.$transaction`, so two concurrent renewals cannot both succeed; the loser sees `count !== 1`, and is treated exactly like a replay. This closes the RF-7 concurrency edge case rather than merely documenting it.
  - **Implementation note — TokenService change**: `TokenService.createRefreshToken` gained an optional `store: Pick<PrismaService, 'refreshToken'> = this.prisma` parameter so the revoke and the new-token insert share one transaction. The default keeps every Task 4 call site and test unchanged.
  - **Implementation note — uniform rejection**: unknown, expired, revoked, concurrently-consumed, and deactivated-account cases all throw one `INVALID_REFRESH_TOKEN_MESSAGE`. A token whose account is missing or inactive also revokes all sessions before rejecting, so a token that outlived its account state cannot be renewed (RF-10). The new access token uses `issueAccessToken` and the replacement refresh token is tagged `refresh` (RF-14).
  - **Tests**: 13 cases covering the new pair and envelope, hash-only lookup, presented-token revocation with a timestamp, the `refresh` issuance tag, use of a transaction, unknown/expired/missing-account 401s, reuse detection revoking every session without minting, the concurrent-claim branch, the deactivated-account refusal, and the uniform message that leaks no internal value.

- [x] **Task 8: Implement Sign-Out Service & Token Revocation**
  - **Covers**: RF-11
  - **Scope**: Implement `signOut` in `AuthService`. Find presented refresh token hash, update `revoked_at = new Date()`. Return standardized success response.
  - **Estimated Time**: 20 min
  - **Done when**: Signing out sets `revoked_at` in the database; subsequent refresh attempts using that token are refused.
  - **Implementation note — idempotent revoke**: `signOut` hashes the presented token and calls `updateMany({ where: { token_hash, revoked_at: null }, data: { revoked_at: new Date() } })`. `updateMany` rather than `update` because sign-out must never reveal whether the token existed: an unknown or already-revoked token is a no-op that still returns the success envelope (`data: null`). The `revoked_at: null` predicate preserves the original timestamp for audit. The raw token is never echoed back (RF-20).
  - **Tests**: 6 cases covering the revocation write and timestamp, the envelope shape, the Spanish message, no echo of the raw token, idempotency on an unknown token, and the pre-lookup hash.

- [x] **Task 9: Implement Inactive Account Guard & Immediate Session Revocation**
  - **Covers**: RF-10
  - **Scope**: Create `deactivateAccount` method in `UserService`. When `User.is_active` is set to false, atomically update all active refresh tokens for that user to `revoked_at = NOW()`.
  - **Estimated Time**: 20 min
  - **Done when**: Deactivating a user immediately revokes all of their refresh tokens, blocking subsequent token renewals.
  - **Implementation note — new `user` module**: no `UserService` existed; the API only had `auth` and `telephony` modules. Per the user's decision, `UserService` lives in a new `apps/api/src/modules/user/` (`services/user.service.ts`, `user.module.ts`), exported and registered in `AppModule`, so future user-management endpoints have a home.
  - **Implementation note — one transaction**: `deactivateAccount(userId)` flips `is_active` to `false` and revokes the account's refresh tokens in a single `prisma.$transaction`, because a deactivated account still holding a renewable session is deactivated in name only. The revocation is scoped `{ user_id, revoked_at: null }`, so another user's sessions and already-revoked rows are untouched, preserving original timestamps. Combined with Task 7's active-account check, an access token stays valid at most until it expires while no refresh can renew it (RF-10 edge case).
  - **Tests**: 7 cases covering the `is_active: false` write, the revocation write and timestamp, the single transaction, the active-only predicate, account scoping, and a void return.

- [x] **Task 10: Implement Auth REST Controller Endpoints**
  - **Covers**: RF-1, RF-5, RF-8, RF-11, RF-18
  - **Scope**: In `apps/api/src/modules/auth/auth.controller.ts`, expose `POST /auth/login`, `POST /auth/refresh`, and `POST /auth/logout` using `SignInDto` and `RefreshTokenDto`. Return standard `{ statusCode, data, message }` responses over TLS.
  - **Estimated Time**: 25 min
  - **Done when**: All three endpoints respond correctly to integration requests, handling token headers and DTO validation.
  - **Implementation note — thin controller**: `AuthController` now injects `AuthService` alongside `RegistrationService`. `login`, `refresh`, and `logout` only route the validated DTO to `signIn`, `refreshSession`, and `signOut`; all policy stays in the service, and each returns the shared `ApiResponse` envelope. HTTP 200 on all three (`@HttpCode`), with Swagger annotations for the 200/401/403/429 outcomes.
  - **Implementation note — RF-18 is transport-level**: TLS is terminated at the AWS ALB and no route is served over plain HTTP in staging or production; there is no application code to add, only the AWS target-group/ACM configuration owned by the infrastructure task. The controller documents this rather than pretending it is a handler concern.
  - **Tests**: 16 cases covering route exposure and DTO forwarding for all three endpoints, the returned envelopes, Spanish validation failures for malformed email / missing password / missing or non-string refresh token (through the real `VALIDATION_PIPE_OPTIONS`), and propagation of 401 (RF-8, RF-7) and 429 (RF-12) from the service.

- [x] **Task 11: Implement Mobile Secure Token Storage Client Service**
  - **Covers**: RF-22
  - **Scope**: In `apps/mobile/src/services/storage/token-storage.ts`, implement `saveTokens`, `getAccessToken`, `getRefreshToken`, and `clearTokens` using `expo-secure-store` (`EncryptedSharedPreferences` on Android). Never write tokens to AsyncStorage or plain SQLite.
  - **Estimated Time**: 25 min
  - **Done when**: Unit test on Android dev client confirms tokens are persisted to and retrieved from `SecureStore`, and wiped completely upon logout.
  - **Implementation note — single canonical store**: `token-storage.ts` is the only module that touches session storage; it imports `expo-secure-store` and nothing else, so AsyncStorage and SQLite are structurally unreachable (RF-22). `saveTokens` validates both halves before the first write, so a partial pair can never be persisted. `ACCESS_TOKEN_KEY`/`REFRESH_TOKEN_KEY` are exported for tests and reuse.
  - **Implementation note — `session.ts` delegates**: the Spec 001 `auth/session.ts` (`saveSession`/`loadSession`/`clearSession`, consumed by `VerifyCodeScreen`) now delegates to `token-storage` and re-exports the keys, preserving its API and tests while removing the duplicated storage logic (AGENTS.md §2.7: one implementation of a shared contract).
  - **Tests**: 5 cases covering both-token persistence, independent retrieval, `null` when absent, refusal of an empty half, and a full wipe on `clearTokens`; the existing 6 `session.spec.ts` cases still pass through the facade.

- [x] **Task 12: Implement Mobile Sign-In UI Screen (LoginScreen.tsx)**
  - **Covers**: RF-15, RF-16, RF-17, RF-21
  - **Scope**: In `apps/mobile/src/screens/auth/LoginScreen.tsx`, create a React Native sign-in screen with email and password inputs, show/hide password toggle, and loading indicators. Handle lockout errors by displaying an active countdown timer in Spanish. On success, store tokens in `expo-secure-store` and navigate to main navigation stack.
  - **Estimated Time**: 30 min
  - **Done when**: User can log in from mobile device, view Spanish validation/lockout banners, persist session securely, and transition to dashboard.
  - **Implementation note — thin screen, pure helpers**: field rules live in `loginValidation.ts` (email format + presence; deliberately no password-length policy, matching `SignInDto` so a short legacy password is not rejected client-side ahead of the uniform RF-8 outcome) and the countdown derivation in `loginLockout.ts` (`lockoutSecondsFromMessage` parses the server's rounded-up Spanish minutes into seconds, reusing `countdown.formatCountdown` for `mm:ss`). `api/auth.ts` gained `loginAccount` and `extractApiStatus` (the status discriminates the 429 lockout from the uniform 401 without string matching).
  - **Implementation note — lockout is a live, disabling countdown (RF-16)**: a 429 starts a deadline-driven `setInterval` that ticks the banner (`Demasiados intentos fallidos. Podrás intentarlo de nuevo en 15:00.`) while `disabled={submitting || locked}` blocks further submits; the server stays the authority. `RF-17` persists via `saveTokens` *before* `onLoggedIn`, so a cold start still finds the session. `AppNavigator` gained a `login` route (now the initial route) wired to `onLoggedIn`/`onGoToRegister`; `DashboardPlaceholder` accepts a session with an optional `telnyxNumber` so both the login and verification paths land on it. *(Superseded: the temporary `DashboardPlaceholder` was later replaced by the restyled tabbed navigation — `CallHistoryScreen`, `ConfigurationScreen`, `UserProfileScreen` — and the assigned number is now rehydrated from `GET /users/me` and cached per account, per Spec 010.)*
  - **Tests**: `LoginScreen.spec.tsx` (8 cases) covers rendering, the visibility toggle, Spanish required/malformed-field errors with no API call, success persistence + navigation, the 401 banner, the 429 countdown ticking `15:00 -> 14:59` with the button disabled, the in-flight spinner, and the register link. `loginValidation.spec.ts` (7) and `loginLockout.spec.ts` (3) cover the pure helpers; `auth.spec.ts` gained the login call and `extractApiStatus`.

- [x] **Task 13: Automated Unit and Integration Test Suite for Spec 002**
  - **Covers**: RF-1 through RF-22
  - **Scope**: Create `apps/api/test/auth/authentication.e2e-spec.ts` testing sign-in, token lifetimes, lockout at 5 attempts, token rotation, reuse compromise detection, sign-out revocation, inactive user rejection, and React Native component test for `LoginScreen`.
  - **Estimated Time**: 30 min
  - **Done when**: `pnpm --filter @moshimoshi/api test:e2e` runs the suite with 100% passing tests.
  - **Implementation note — in-memory boundary extended**: `test/support/in-memory-prisma.ts` now models the `RefreshToken` table (a `refreshToken.create/findFirst/update/updateMany` delegate plus a `seedRefreshToken` helper) and the `User` lockout columns (`failed_sign_in_attempts`, `locked_until`), so rotation, reuse revocation, and the lockout progression run against the real services over real HTTP.
  - **Implementation note — real hashing, cheap parameters**: `beforeAll` computes a genuine Argon2id hash with reduced cost (`m=4096,t=2`); `argon2.verify` reads its parameters from the encoded hash, so the credential check is real while the 5-attempt lockout stays fast. `TIMING_EQUALIZER_HASH` (full cost) still exercises the unknown-email path once.
  - **Tests**: `authentication.e2e-spec.ts` (17 cases) covers 15-minute access / 7-day refresh issuance with hash-only storage and no secret leakage (RF-1, RF-2, RF-20), uniform 401 for wrong-password vs unknown-email and counter recording (RF-8), 403 unverified/inactive (RF-9, RF-10), counter reset (RF-13), lockout on the 5th failure plus refusal-while-locked without verifying the password (RF-12), rotation with revocation timestamps (RF-5, RF-6), replay detection revoking every session and refusing the rotated token (RF-7), unknown/expired/deactivated-account 401s, idempotent sign-out (RF-11), and Spanish validation 400s. The React Native component test is `LoginScreen.spec.tsx` (Task 12).
