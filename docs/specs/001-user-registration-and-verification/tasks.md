# Tasks: Spec 001 — User Registration and Session Issuance

Execution plan for user registration, phone normalization, atomic number assignment, session issuance and the mobile registration screen. The task bodies below are historical: the plan was written for the SMS flow and is kept for traceability.

---

## ⚠️ SMS verification removed and the spec amended (2026-11-01)

Telnyx Verify charged **$0.24 per message** and every registration cost one. Registration is a single
request: it creates the account, provisions the virtual number, and returns a persisted session, so the
user lands signed in with no code entry step. `spec.md` now describes this flow; the earlier revision
still required Verify and is no longer the authority.

**Removed:** the `verify-phone` and `resend-code` endpoints, `TelnyxVerifyService` and its tests, the
`VerifyCodeDto`/`ResendCodeDto`, `UnverifiedAccountCleanupService` and its cron, the mobile
`VerifyCodeScreen`, and the code-validity half of `countdown.ts`.

**Also removed with this amendment:** the now-unused `VerificationDeliveryLog` table and
`User.delivery_logs` relation (migration `20261101000000_drop_verification_delivery_log`), and the
`'verification'` session-issuance type.

**What replaced them:** `RegistrationRateLimiterService` (5 per IP per hour). Verification made
registration expensive enough to throttle abuse for free; removing it removed that brake *and* made
every successful registration permanently claim a Telnyx number. The throttle restores it, and
`VirtualNumberService.releaseNumberForUser` exists so the next feature that deletes an account cannot
strand pool numbers.

**RF-5 is generic for both credentials.** A duplicate email **and** a duplicate phone return the same
acknowledgement with `data: null`; the earlier split, which reported the phone explicitly, was an
enumeration oracle and has been removed.

**Sessions are persisted.** The earlier implementation signed a refresh token at registration without
writing a row, so the first renewal after the 15-minute access token expired was refused. Registration
now uses the same `TokenService.createRefreshToken` path as sign-in, and an e2e test redeems the token.

**`is_verified` is kept and always `true`.** Login, the ephemeral-token gate, and telephony eligibility
all read it; dropping the column would have been a much wider diff for no behavioural gain.

Note: while verifying the earlier change, two **wrong Telnyx endpoints** were found in the old Verify
service (`/v2/verifications/by_phone_number/sms` and
`/v2/verifications/by_phone_number/actions/verify` both 404). They had been asserted by their own
passing unit tests, so registration had never actually sent a code.

**The dependency graph below is historical.** Tasks 5, 8, 11, 12 and 14 are removed; the current flow is
Task 1 → 2 → 3 → 4 → 6 → 7 → 9 → 10 → 13 → 15.

---

## Task Dependency Graph (historical)

```
Task 1 (E.164 Shared Utility) ──► Task 2 (Registration DTOs) ──┐
Task 3 (Prisma Schema) ──┬──► Task 4 (Argon2id Hashing) ──────┴──► Task 6 (Registration Service) ──┬──► Task 7 (Resend / Rate Limit) ──┐
                         └──► Task 5 (Telnyx Verify Service) ─────────────────────────────────────┤                                   │
                                                                                                ├──► Task 8 (Code Verification) ───┤
                                                                                                ├──► Task 9 (Virtual Num Assign) ──┼──► Task 10 (Endpoints) ──┬──► Task 13 (RegisterScreen) ──┐
                                                                                                ├──► Task 11 (24h Cleaner) ────────┤                            │                             │
                                                                                                └──► Task 12 (Unverified Guard) ──┘                            ├──► Task 14 (VerifyCodeScreen) ┼──► Task 15 (E2E Tests) ─────┘
```

---

- [x] **Task 1: Implement Canonical E.164 Normalization Utility in Shared Package**
  - **Covers**: RF-3, RF-4
  - **Scope**: Create `normalizePhoneNumber` and `isValidE164` in `packages/shared/src/phone/normalize.ts`. Accept raw strings with spaces, dashes, parentheses, or national prefixes and normalize to strict E.164 format. Reject invalid lengths or non-numeric inputs.
  - **Estimated Time**: 20 min
  - **Done when**: Unit tests in `packages/shared` pass for international numbers (e.g., `+51 999 999 999`, `(51) 999-999-999`, `999999999` with default country) and return valid E.164 strings or throw validation errors.

- [x] **Task 2: Define Registration DTOs with Spanish Validation Feedback**
  - **Covers**: RF-1, RF-4, RF-26
  - **Scope**: Create `RegisterUserDto` in `apps/api/src/modules/auth/dto/register-user.dto.ts` using `class-validator` and `class-transformer`. Apply email formatting, minimum password length (>=8 chars), and phone number transformation via the shared normalization helper. Configure error decorators with localized Spanish messages.
  - **Estimated Time**: 20 min
  - **Done when**: Validation pipe rejects malformed emails, short passwords, or invalid phone numbers with Spanish error messages and returns 400 Bad Request.

- [x] **Task 3: Create Prisma Database Migration for User States & Verification Dispatch Log** — **Verification dispatch log dropped 2026-11-01**
  - **Covers**: RF-1, RF-2, RF-8, RF-15, RF-25
  - **Scope**: Update `apps/api/prisma/schema.prisma` with `is_verified` (boolean, default false), `destination_personal_number` (string, E.164), `password_hash` (string), and create `VerificationDeliveryLog` model (`log_id`, `user_id`, `telnyx_verification_id`, `channel`, `status`, `sent_at`). Run Prisma migration. **No local verification-code table**: per RF-25, code generation, storage, expiration, and attempt counting belong to the Telnyx Verify API profile (Task 5), so the server persists only Telnyx verification session IDs and delivery status. Do not add a `PhoneVerificationCode` model or any `code_hash` / `failed_attempts` / `expires_at` / `is_invalidated` column.
  - **Estimated Time**: 25 min
  - **Done when**: `prisma migrate dev` completes successfully and Prisma Client types generate without errors.
  - **Implementation note — the personal number is unique**: `destination_personal_number` carries a `@unique` index (migration `20261002000000_add_unique_destination_personal_number`), matching `email` and `telnyx_number`. Without it, the application-level collision check in `RegistrationService.register` is the only defence, and two concurrent registrations of the same number can both pass it and commit separate accounts for one handset. Because the index is enforced by the database, the losing insert raises Prisma `P2002`; `register` answers that with the same generic acknowledgement as every other outcome, so the constraint cannot surface as a 500 or an enumeration signal (RF-5). Added after Task 12 was complete, as a follow-up hardening of the registration schema.

- [x] **Task 4: Implement Password Hashing Service using Argon2id**
  - **Covers**: RF-2, RF-23
  - **Scope**: Create `PasswordHasherService` in `apps/api/src/modules/auth/services/password-hasher.service.ts` wrapping `argon2` with Argon2id parameters (memory-hard, random salt). Ensure passwords are never logged or stored plaintext.
  - **Estimated Time**: 20 min
  - **Done when**: Unit tests verify password hashing produces verifiable Argon2id hashes, detects mismatched passwords, and masks credentials from loggers.

- [x] **Task 5: Implement Telnyx Verify API Integration Service (Dispatch & Verify)** — **REMOVED 2026-11-01**
  - **Covers**: RF-7, RF-9, RF-10, RF-11, RF-12, RF-24, RF-25
  - **Scope**: Implement `TelnyxVerifyService` in `apps/api/src/modules/telephony/services/telnyx-verify.service.ts` connecting to Telnyx Verify API REST endpoints (`/v2/verifications/by_phone_number/sms` and `/v2/verifications/by_phone_number/actions/verify`). Delegate 6-digit SMS code dispatch, 10-minute expiration, and verification matching to Telnyx Verify API.
  - **Estimated Time**: 25 min
  - **Done when**: Unit tests mock Telnyx Verify API responses, confirming code dispatch initiation and verifying submitted codes return accepted/rejected status cleanly.
  - **Implementation note**: `verifyCode` returns a discriminated `outcome` (`accepted` | `rejected` | `expired` | `max_attempts_exceeded`) mapped from Telnyx's `response_code`, because Task 8 must branch differently on an expired session (RF-12) than on an exhausted attempt limit (RF-13). Unrecognised codes degrade to `rejected` so an unknown value can never promote an account to verified. **Caveat**: the verify endpoint is implemented as `POST /v2/verifications/by_phone_number/actions/verify` with `{ phone_number, code }`, per this task's scope. Telnyx's current documentation instead shows the path form `/by_phone_number/{phone_number}/actions/verify` with `{ code, verify_profile_id }`. Reconciling this needs a live credential and is left open.

- [x] **Task 6: Implement Registration Service with Anti-Enumeration, Reset & Dispatch Logging**
  - **Covers**: RF-1, RF-5, RF-6, RF-7, RF-8, RF-15, RF-17
  - **Scope**: Implement `register` method in `RegistrationService`. If email or phone exists on an active verified user, return a generic 200/201 response without disclosing existence. If email or phone exists on a pending unverified user, cancel/delete the prior unverified account atomically and create the new unverified user. Request a verification session from the Telnyx Verify API (Task 5) and write a `VerificationDeliveryLog` row carrying the timestamp, the Telnyx verification ID, and the returned delivery status (RF-8). The code itself is generated and sent by Telnyx; this service never generates one. If Telnyx refuses the dispatch, record the failure in the same log, surface a Spanish retry message without leaking Telnyx error detail, and let the user retry through Task 7 within the RF-14 limit (RF-17).
  - **Estimated Time**: 30 min
  - **Done when**: Registration creates an unverified user in PostgreSQL, writes a delivery log row for the dispatch, returns generic success when tested against existing verified credentials, replaces pending unverified duplicates, and records a dispatch failure without throwing an uncaught exception.
  - **Implementation note**: Implemented in `apps/api/src/modules/auth/services/registration.service.ts`. The acknowledged message is a single constant shared by every branch, including the dispatch-failure branch, so a failed SMS stays indistinguishable from a delivered one. Replacing an unverified duplicate relies on `onDelete: Cascade` from Task 3, which removes its delivery logs and frees the resend budget.

- [x] **Task 7: Implement Verification Code Resend Service with Rolling 1-Hour Rate Limiting**
  - **Covers**: RF-8, RF-14, RF-17
  - **Scope**: Create `resendVerificationCode` method in `RegistrationService`, which doubles as the retry path for the dispatch failure in Task 6. The 3-per-rolling-hour limit in RF-14 is ours, not Telnyx's, so it is enforced locally: query `VerificationDeliveryLog` for dispatches to this account within the last 60 minutes and reject with a Spanish rate-limit error once >= 3 exist. Otherwise request a fresh verification session from the Telnyx Verify API and write the new dispatch to `VerificationDeliveryLog` (RF-8).
  - **Estimated Time**: 25 min
  - **Done when**: 3 consecutive resend requests succeed within an hour; the 4th request throws HTTP 429 Too Many Requests with message in Spanish indicating rate limit.
  - **Implementation note**: NestJS 10 ships no 429 exception, so `TooManyRequestsException` was added at `apps/api/src/common/exceptions/too-many-requests.exception.ts`. The window is computed from `sent_at` on every request, so no timer state survives a restart. The budget counts **all** dispatches for the account, including the registration SMS, not resends alone: otherwise a caller could alternate register and resend to obtain unlimited codes.

- [x] **Task 8: Implement Code Verification Service over Telnyx Verify API** — **REMOVED 2026-11-01**
  - **Covers**: RF-9, RF-10, RF-11, RF-12, RF-13, RF-18
  - **Scope**: Implement `verifyCode` method in `RegistrationService`, delegating the match to `TelnyxVerifyService.verifyCode` (Task 5) and branching only on the Telnyx response. `accepted` sets `is_verified = true` (virtual-number assignment and token issuance are Task 9). A rejection for an invalid or expired code returns a localized Spanish validation error. A maximum-attempt-limit response marks the verification session invalidated in `VerificationDeliveryLog` and requires a new dispatch. On success, mark all pending Telnyx verification sessions for that user completed. **No local code storage and no local attempt counter**: under RF-9 the 10-minute validity and the attempt limit are properties of the Telnyx Verify profile, and under RF-25 the server never stores a code, a code hash, a `failed_attempts` counter, or an `is_invalidated` flag on a local code. The only verification persistence is the `VerificationDeliveryLog` rows written by Tasks 6 and 7.
  - **Estimated Time**: 30 min
  - **Done when**: With `TelnyxVerifyService` mocked, an `accepted` response verifies the account, a rejected code returns the Spanish error, and a maximum-attempt-limit response invalidates the session and demands a resend; no branch writes a code or an attempt counter to the database.
  - **Implementation note**: `invalidated` is applied only to the terminal outcomes (`expired`, `max_attempts_exceeded`); a single wrong code leaves the session `pending` so the user can retry it. A test asserts the serialised user and log rows contain neither the submitted code nor any `code_hash` / `failed_attempts` field, which is the direct check for RF-25.

- [x] **Task 9: Integrate Atomic Virtual Number Assignment on Verification**
  - **Covers**: RF-10, RF-19
  - **Scope**: In `RegistrationService.verifyCode`, atomically query and assign an available virtual number from the pre-allocated pool (Spec 004 RF-1) within the verification database transaction. Update `User.telnyx_number`. Issue session tokens via `AuthService`.
  - **Estimated Time**: 25 min
  - **Done when**: Verification transaction commits `is_verified = true`, assigns an available `telnyx_number`, and returns `{ accessToken, refreshToken, user: { telnyxNumber } }`.
  - **Implementation note — pool storage**: no pre-allocated number table existed, so one was added as an approved architectural decision: model `VirtualNumberPool` (`number_id`, `phone_number` unique, `is_assigned`, `assigned_at`, `created_at`) in migration `20261001130000_add_virtual_number_pool`. Populating it is out of scope, per Spec 004.
  - **Implementation note — atomicity**: the claim is a compare-and-swap. `findFirst` picks a candidate, then `updateMany({ where: { number_id, is_assigned: false } })` must report `count === 1`; if a concurrent transaction won the row, the update matches nothing and no number is double-issued. Setting `is_verified` happens inside the same transaction, because a verified account with no number is an account that can never receive a call.
  - **Implementation note — empty pool**: when the pool is exhausted, verification fails with a Spanish message and the account is left unverified, so the user can retry. The alternative, verifying without a number, would create an unusable account and repairing it later needs a background job that `AGENTS.md` 10 excludes from the MVP.
  - **Implementation note — tokens**: `AuthService.issueSessionTokens` issues the Spec 002 RF-1 pair (15 min access, 7 day refresh) signed from `JWT_SECRET`. Refresh-token hashing, rotation, and revocation stay in Spec 002, so the issued refresh token is not yet persisted and cannot yet be redeemed. Coverage note: the assignment is asserted against **RF-11**, which states the number is assigned on successful verification; the RF-19 reference in this task appears to be a typo and was not implemented.
  - **Amendment — the number is write-once**: `verifyCode` originally had no guard against a verified account re-verifying, so a verified user could resend a code, submit it, and overwrite `telnyx_number`, orphaning the previous number and consuming a fresh pool entry on every repetition. Spec 001 already lists "updating or replacing the telephone number of an already verified account" as out of scope, so `verifyCode` now refuses an already-verified account before the Telnyx call and before any claim, and `resendVerificationCode` sends it nothing. Verified against live PostgreSQL: a verified user re-submitting a code received 400, kept its existing number, and left the spare pool number unassigned.

- [x] **Task 10: Create Registration & Verification REST Controllers**
  - **Covers**: RF-1, RF-5, RF-6, RF-10, RF-11, RF-14, RF-23
  - **Scope**: Implement `AuthController` routes: `POST /auth/register`, `POST /auth/verify-phone`, and `POST /auth/resend-code` in `apps/api/src/modules/auth/auth.controller.ts`. Register the global `ValidationPipe` using `VALIDATION_PIPE_OPTIONS` from `apps/api/src/common/validation-pipe.options.ts`, which the Task 2 specs already assert against. Return standardized API responses `{ statusCode, data, message }`.
  - **Estimated Time**: 25 min
  - **Done when**: Endpoints accept DTOs over HTTPS/TLS, route to services, handle validation exceptions, and return standard JSON payloads.
  - **Implementation note**: `VerifyCodeDto` and `ResendCodeDto` added. The controller spec drives payloads through the real `VALIDATION_PIPE_OPTIONS` so the Task 2 DTO rules cannot drift from what the routes accept; it reads the Spanish text off `BadRequestException.getResponse().message`, because NestJS leaves `error.message` as the generic "Bad Request Exception". `register` and `resend-code` return 201, `verify-phone` returns 200. Verified against live PostgreSQL: 400 with the Spanish message for a malformed email and for a non-6-digit code, 400 rejecting an undeclared property, 201 with the anti-enumeration message, and 429 once the RF-14 budget is spent.

- [x] **Task 11: Implement Request-Time and Cron 24-Hour Unverified Account Cleaner** — **REMOVED 2026-11-01**
  - **Covers**: RF-15
  - **Scope**: Implement a `@Cron('0 * * * *')` job in `UnverifiedAccountCleanupService` that purges or marks inactive unverified accounts created > 24 hours ago. Add a request-time guard in `RegistrationService.verifyCode` that checks `created_at <= NOW() - 24 hours` and rejects expired verifications.
  - **Estimated Time**: 25 min
  - **Done when**: Accounts created 24h 1m ago are rejected at verification request time and cleaned by the scheduled task, releasing their phone numbers.
  - **Implementation note — purge, not deactivate**: the row is deleted rather than flagged inactive. RF-15 requires the account to release its place so the user can register again, and `email` is a unique column, so setting `is_active = false` would leave the abandoned account squatting on its address. The delivery logs go with it through the `onDelete: Cascade` from Task 3.
  - **Implementation note — one statement**: `deleteMany({ is_verified: false, created_at: { lte: cutoff } })` is a single statement, so idempotency is structural rather than something a transaction has to defend; a second run matches nothing and returns 0. Only `is_verified` is filtered on, so a verified account keeps its row and its virtual number at any age.
  - **Implementation note — job naming**: `@Cron` is given an explicit `name`. Without one, `@nestjs/schedule` keys the job by a random UUID, which leaves it unidentifiable in logs and unreachable via `SchedulerRegistry`; naming it also makes the "background cleanup" half of RF-15 assertable, since a `@Cron` method that no scheduler discovers fails silently while every unit test still passes. `ScheduleModule.forRoot()` was added to `app.module.ts`; without it the decorator is inert.
  - **Implementation note — request-time half**: the guard sits in `RegistrationService.verifyCode` *before* the outbound Telnyx call, so an expired account costs no network round trip and consumes no pool number. It rejects only, and leaves deletion to the job, so a single request can never race the cron. The TTL is a property of the unverified state, so a verified account is never expired by age. Both halves are needed: the spec requires the account to be rejected as expired "even if the background cleanup worker has not yet completed", so behaviour is unchanged if the job is down.
  - **Verified against live PostgreSQL**: the exact job query purged 1 of 3 seeded accounts, keeping the fresh unverified one and a 90-day-old verified one, and returned 0 on a second run. Over HTTP, a 25h-old unverified account returned 400 with the Spanish expiry message (not the Telnyx error, proving the guard runs first), while a 2h-old account passed the guard and proceeded to Telnyx.
  - **Amendment — expiry reply is non-disclosing**: the request-time guard originally answered an expired account with a distinct "your account expired, register again" message. That message is itself an enumeration oracle: it needs no secret to trigger, so any caller could confirm an email was registered simply by submitting a random code. It now returns the same generic message as an unknown email. The cost is that an expired user is not told to re-register, which is the deliberate trade for consistency with RF-5's anti-enumeration design elsewhere (`register`, `resend`, and the 401 all use generic text).
  - **Amendment — resend respects expiry and suspension**: `resendVerificationCode` previously checked only `is_verified`, so an account past 24h could still request a resend and receive a real, billable SMS it could never redeem. It now treats expired and suspended accounts exactly like an unknown email: the generic acknowledgement, no dispatch, and no RF-14 budget spent. The same `isVerificationUnavailable` predicate guards both `verifyCode` and `resendVerificationCode`, so the two endpoints cannot drift.
  - **Amendment — suspended accounts cannot verify**: `verifyCode` ignored `is_active`, so a suspended account could complete verification, claim a pool number, and mint tokens it could never use, permanently consuming a pool entry. It is now refused like an unknown email, before the Telnyx call and before any claim.
  - **Re-verified against live PostgreSQL**: expired and unknown emails now return byte-identical 400 responses on `verify-phone` and byte-identical 201 responses on `resend-code`, with zero delivery-log rows created for the expired account. The hourly cron independently purged a 25h-old seeded account during the same session.

- [x] **Task 12: Implement Unverified Account Check in Sign-In Guard** — **REMOVED 2026-11-01** (the guard remains as a defensive branch; no account can be unverified)
  - **Covers**: RF-16
  - **Scope**: In `AuthService.validateCredentials` (used by sign-in), verify email and password first. If valid, check `is_verified`. If false, throw HTTP 403 Forbidden with Spanish message `'La verificación de número telefónico está incompleta'`. If credentials invalid, throw 401 without disclosing existence.
  - **Estimated Time**: 20 min
  - **Done when**: Invalid password returns 401 Unauthorized; correct password with `is_verified = false` returns 403 Forbidden with unverified verification error message.
  - **Implementation note — ordering is the requirement**: the password is compared *before* `is_verified` is read, exactly as RF-16 words it ("verify credentials first and, if valid, refuse access"). Inspecting the flag first would make the 403 an oracle for which email addresses are registered, and would reject a correct password for the wrong reason. A test pins this: an unverified account with a wrong password gets 401, never 403.
  - **Implementation note — 401 is indistinguishable**: unknown email and wrong password raise the same `UnauthorizedException` with the same message, so the response body discloses nothing.
  - **Implementation note — response timing**: Argon2id is deliberately slow, so an unknown email is still compared against a constant Argon2id hash of a throwaway string. Skipping that comparison would make "no such account" measurably faster than "wrong password" and reintroduce enumeration through latency. The constant is not a secret and can never authenticate anyone.
  - **Implementation note — scope**: no token is signed here. Sign-in issuance belongs to Spec 002, so the method returns the account subject and stops.
  - **Amendment — `is_active` check**: RF-16 covers the unverified case, but a suspended account (`is_active = false`) has a valid password and a verified phone, so neither RF-16 branch rejected it and it could sign in normally. The check was added after the password comparison, for the same anti-enumeration reason as the rest of the method, returning 403 with its own Spanish message. The revocation half of Spec 002 RF-10 is not implementable yet, since the `RefreshToken` table arrives with Spec 002. Sign-in has no HTTP route in Spec 001, so this is covered by unit tests only.

- [x] **Task 13: Implement Mobile Registration UI Screen (RegisterScreen.tsx)**
  - **Covers**: RF-20, RF-26
  - **Scope**: In `apps/mobile/src/screens/auth/RegisterScreen.tsx`, build a responsive React Native registration form with inputs for email, password, and telephone number with national prefix hint. Reuse `normalizePhoneNumber` from `@moshimoshi/shared` for the local pre-submission check so the device and API normalize identically. Validate inputs locally before submission, display error alerts in Spanish, and navigate to `VerifyCodeScreen` with registration context upon success.
  - **Estimated Time**: 30 min
  - **Done when**: Registration screen renders on Android dev client, validates inputs, handles API submission, and transitions to verification screen with the phone number context.
  - **Implementation note — state-based navigation**: the mobile stack (AGENTS.md §3) carries no navigation library, so the two screens receive typed callbacks instead of a navigator, and `src/navigation/AppNavigator.tsx` switches routes with `useState`. `App.tsx` now renders `AppNavigator`. Screens stay decoupled from how they are mounted.
  - **Implementation note — shared normalization is the only E.164 source**: `registerValidation.ts` derives its country list from `SUPPORTED_COUNTRY_CODES`/`COUNTRY_CALLING_CODES` and calls `normalizePhoneNumber` from `@moshimoshi/shared`, so the device and API normalize identically (Constitution §7). No second implementation exists.
  - **Implementation note — RF-5 is tolerated in the UI**: `onRegistered` advances regardless of the acknowledgement body, because an unknown email, an already-registered email, and a fresh registration all return the same generic 201. The screen never branches on existence.
  - **Implementation note — validation is extracted for testing**: the pure `validateRegistrationInput` (messages identical to the API's Spanish DTO messages) is unit-tested; the JSX is not rendered here because no component-test renderer is installed in `apps/mobile` (see Task 14 note).

- [x] **Task 14: Implement Mobile Phone Verification UI Screen (VerifyCodeScreen.tsx)** — **REMOVED 2026-11-01**
  - **Covers**: RF-21, RF-22, RF-26
  - **Scope**: In `apps/mobile/src/screens/auth/VerifyCodeScreen.tsx`, build a 6-digit PIN input with auto-focus and paste support. Display an active 10-minute countdown timer (`mm:ss`), a "Reenviar código" button with rolling rate limit handling, and a "Cambiar número" button that triggers registration reset. Persist session tokens to `expo-secure-store` and navigate to dashboard upon completion.
  - **Estimated Time**: 30 min
  - **Done when**: User enters 6-digit code, sees countdown timer, submits code successfully, tokens are stored, and navigation redirects to dashboard.
  - **Implementation note — countdown is a tested pure helper**: `countdown.ts` (`CODE_VALIDITY_SECONDS = 600`, `secondsRemaining`, `formatCountdown`) owns the 10-minute window (RF-9) so the timer never contacts the API. "Reenviar código" restarts it locally; a 429 from the rolling window surfaces in Spanish through `extractApiErrorMessage`.
  - **Implementation note — paste support without a second field**: `onChangeText` strips non-digits and truncates to six, so pasting a 6-digit SMS code into the single field works; there is no separate OTP view or clipboard permission.
  - **Implementation note — tokens persisted before navigation**: `saveSession` writes both tokens to `expo-secure-store` and `onVerified` is called only after it resolves, so a cold start after verification finds a session (RF-22).
  - **Implementation note — dashboard is a placeholder**: no dashboard specification exists, so `AppNavigator.tsx` renders a minimal `DashboardPlaceholder` showing the assigned virtual number and is explicitly marked temporary; it is the destination RF-22 requires without inventing dashboard behaviour. *(Superseded: the temporary `DashboardPlaceholder` was later replaced by the restyled tabbed navigation, and the assigned virtual number is now rehydrated from `GET /users/me` and cached per account, per Spec 010.)*
  - **Implementation note — rendering coverage is deferred**: `@testing-library/react-native` / `react-test-renderer` are not resolvable from `apps/mobile`, and Task 15 explicitly owns the React Native component tests for both screens. Tasks 13/14 therefore test the extracted logic, API calls, and secure-store interactions; adding a renderer is a separate decision reserved for Task 15.

- [x] **Task 15: Automated Unit and Integration Test Suite for Spec 001**
  - **Covers**: RF-1 through RF-26
  - **Scope**: Implement integration tests in `apps/api/test/auth/registration.e2e-spec.ts` testing happy path (register -> SMS -> verify -> assigned number -> session tokens), edge cases (anti-enumeration, rate limit 3/hr, E.164 normalization including national-format input, Telnyx attempt-limit response handling, dispatch-failure logging, and 24h expiry), plus React Native component test for `RegisterScreen` and `VerifyCodeScreen`. Attempt counting is asserted as a Telnyx Verify API response, never as a local counter.
  - **Estimated Time**: 30 min
  - **Done when**: `pnpm --filter @moshimoshi/api test:e2e` and mobile component tests pass 100% green covering all Spec 001 functional criteria.
  - **Implementation note — suite result**: `apps/api/test/auth/registration.e2e-spec.ts` holds 19 cases (all green) and the two component specs add 17 (all green). Full Spec 001 totals: shared 31, mobile 56, api unit 162, api e2e 19; `pnpm -r typecheck`, `pnpm -r lint`, `pnpm --filter @moshimoshi/api build` are all clean.
  - **Implementation note — only the external boundaries are mocked**: the e2e suite boots the real `AppModule`, applies the same global `ValidationPipe(VALIDATION_PIPE_OPTIONS)`, and drives routes over `supertest`, so routing, DTO transformation, and exception-to-status mapping are exercised for real. PostgreSQL is replaced by `test/support/in-memory-prisma.ts` and the Telnyx Verify API by a fake that records dispatched numbers and returns scripted outcomes (RF-24, no real key). Two helper files are new: `test/jest-e2e.json` (rootDir `..`, `test/.*\.e2e-spec\.ts$`) and `test/support/test-env.ts`, which seeds `JWT_SECRET`/`DEFAULT_COUNTRY_CODE` before `ConfigModule` reads them (the committed `.env` omits the secret). Because persistence is faked, this suite does not prove the unique indexes — that remains the migration's and the service unit tests' job, and is the documented trade-off for a hermetic, DB-less CI run.
  - **Implementation note — happy path covers the whole spine**: one flow asserts RF-1 (account stored, `is_verified = false`, password only as a hash), RF-7 (SMS dispatched to the E.164 number and logged `pending`), RF-11 (verify accepts, claims the pool number, flips `is_verified`), RF-18 (pending sessions marked `completed`), and RF-22 (signed access/refresh tokens). The JWT payload is decoded without a crypto dependency to assert the `sub`/`tokenType` claims.
  - **Implementation note — edge cases map to criteria**: RF-3/RF-4 (national-format and formatted-international input both normalize, unparseable input is a Spanish 400), RF-5 (verified vs fresh registration, unknown vs verified on both `verify-phone` and `resend-code`, and a forced P2002 race all return byte-identical generic responses), RF-14 (three dispatches allowed, the fourth is a Spanish 429), RF-17 (a dispatch failure is logged `failed`, still acknowledged generically, and leaks no internal text), RF-13 (Telnyx `max_attempts_exceeded` invalidates the session, no detail leak), RF-12/RF-26 (plain rejection is the Spanish invalid-code message and leaves the session usable), RF-15 (a 25h-old account is rejected before any Telnyx call, and a resend spends no SMS or rate-limit budget). Attempt counting is asserted purely from the fake's Telnyx responses, never a local counter.
  - **Implementation note — component renderer deferral resolved**: `@testing-library/react-native@13.3.3` and `react-test-renderer@19.2.3` were added as `apps/mobile` devDependencies, unblocking the render coverage Tasks 13/14 deferred. The specs use the core `render`/`fireEvent`/`screen` API and read `.props`, avoiding custom matchers. The VerifyCodeScreen countdown is frozen with `jest.useFakeTimers()` + `setSystemTime` so the 10:00 assertion is deterministic rather than racing wall-clock time.
  - **Implementation note — component coverage**: `RegisterScreen.spec.tsx` pins RF-20/RF-26 (PE default and calling-code prefix, required and malformed-email Spanish errors, E.164 payload + `onRegistered`, re-normalization when the country switches, API-message passthrough and generic fallback, in-flight spinner). `VerifyCodeScreen.spec.tsx` pins RF-21/RF-22/RF-14/RF-26 (10:00 countdown and destination, digits-only truncation to six, incomplete-code guard, `saveSession` before `onVerified`, Spanish verify error with nothing stored, spinner, and resend clearing the code + restarting the countdown + showing the notice, plus the 429 resend error and the change-number callback). No production code changes were required.
