# Tasks: Spec 010 — User Profile Retrieval and Session Identity

Execution plan for exposing the account's own profile (including the assigned virtual number) to the authenticated client, binding every session to the account identifier it belongs to, and caching the profile per account so it survives a cold start and displays offline.

---

### Task Dependency Graph

```
Task 1 (Shared UserProfile) ──► Task 2 (UserService.getProfile) ──► Task 3 (GET /users/me) ──┐
                                                                                              ├──► Task 8 (AppNavigator rehydrate) ──► Task 10 (Verification)
Task 4 (Session identity) ──► Task 7 (Token storage + restore) ──────────────────────────────┤
Task 5 (Mobile fetchUserProfile API) ────────────────────────────────────────────────────────┤
Task 6 (Per-user profile cache) ─────────────────────────────────────────────────────────────┘
Task 9 (Login/Register persist identifier) ──► Task 7
```

---

- [x] **Task 1: Define the Shared Account Profile Contract**
  - **Covers**: RF-1, RF-4, RF-13
  - **Scope**: In `packages/shared/src/user/profile.ts`, define the `UserProfile` interface consumed by both apps (`userId`, `email`, `telnyxNumber`). Export it from `packages/shared/src/index.ts`. Keep it a plain interface with no framework decorators or side effects.
  - **Estimated Time**: 15 min
  - **Done when**: Both `apps/api` and `apps/mobile` can import `UserProfile` from `@moshimoshi/shared` with no duplication of the shape.
  - **Implementation note - nullable number**: `telnyxNumber` is `string | null` because `User.telnyx_number` is `String? @unique` in `packages/shared`'s consumer schema; an account exists before its number is provisioned, so the contract must model "not assigned yet" (RF-13) rather than pretend a value always exists.
  - **Implementation note - no push token**: the interface deliberately has no `fcmToken` field, so no consumer can even express a profile that carries the device token (RF-4). The push token stays server-side on `User.fcm_token`.
  - **Verified**: `@moshimoshi/shared` is consumed as TypeScript source by both apps, so the single interface is the only definition of the profile shape (AGENTS.md 2.7).

- [x] **Task 2: Implement `UserService.getProfile`**
  - **Covers**: RF-1, RF-3, RF-4
  - **Scope**: Add `getProfile(userId): Promise<UserProfile>` to `apps/api/src/modules/user/services/user.service.ts`. Select only `user_id`, `email`, and `telnyx_number`; throw `NotFoundException` when the account is absent; map to the shared shape.
  - **Estimated Time**: 20 min
  - **Done when**: A valid account id returns the three profile fields; an unknown id throws not-found; no other column is read.
  - **Implementation note - narrow select**: the Prisma `select` lists exactly the three visible columns, so `fcm_token` (and `password_hash`) are structurally unreachable (RF-4) rather than merely "not returned". A later column added to `User` does not leak automatically.
  - **Implementation note - Spanish not-found**: the missing-account branch throws `NotFoundException('La cuenta no existe.')`, matching the client-facing Spanish convention (RF-18) and giving the mobile cache a distinct status to react to.
  - **Tests**: `user.service.spec.ts` covers the mapping, the narrowed select, and the not-found branch.
  - **Verified**: `pnpm --filter @moshimoshi/api test` green.

- [x] **Task 3: Expose `GET /users/me`**
  - **Covers**: RF-1, RF-2, RF-4, RF-15
  - **Scope**: Add a `GET me` handler to `apps/api/src/modules/user/user.controller.ts`, guarded by `JwtAuthGuard`, returning the standard `{ statusCode, data, message }` envelope. Derive the account id from the verified token subject, never from the request body.
  - **Estimated Time**: 20 min
  - **Done when**: An authenticated request returns the profile envelope; an unauthenticated request is rejected with 401 and no profile payload.
  - **Implementation note - subject, not body**: the handler reads `request.user.user_id` from the JWT strategy output, so a client can only ever read its own profile (there is no `:id` path parameter to tamper with). This is the same rule the Spec 009 push endpoints follow.
  - **Implementation note - TLS is transport-level**: RF-15 is enforced by the ALB terminating TLS; there is no application handler concern, matching Spec 002 RF-18.
  - **Tests**: `user.controller.spec.ts` covers route exposure, the envelope, the forwarding of `user_id` to the service, the 401 path, and that the service is not called without a subject.
  - **Verified**: `pnpm --filter @moshimoshi/api test` green.

- [x] **Task 4: Bind Every Session to the Account Identifier**
  - **Covers**: RF-5, RF-6
  - **Scope**: Extend the session payload with `userId`. `SessionTokens` gains `userId: number`; `signIn`, `refreshSession`, and `issueSessionTokens` in `apps/api/src/modules/auth/services/auth.service.ts` all return it. Update `registration.service.ts` call sites.
  - **Estimated Time**: 25 min
  - **Done when**: A sign-in response and a refresh response both carry the account identifier alongside the access and refresh tokens; the identifier is the account's own `user_id`.
  - **Implementation note - one issuance point**: `issueSessionTokens` is the shared helper sign-in and registration flow through, and `refreshSession` returns the identifier from the token row's `user_id`; the identifier therefore comes from the authenticated account on both the issuance and renewal paths (RF-5, RF-6).
  - **Implementation note - no new persistence**: the identifier is derived at issuance, not stored in `RefreshToken`, so a rotation cannot drift from the account it belongs to.
  - **Tests**: `auth.service.spec.ts` assertions updated to include `userId: 7`; `registration.service` and controller paths still land the `user.userId` in the registration response.
  - **Verified**: `pnpm --filter @moshimoshi/api test` green.

- [x] **Task 5: Implement the Mobile Profile API Call**
  - **Covers**: RF-1, RF-2
  - **Scope**: Add `apps/mobile/src/api/user.ts` with `USER_PROFILE_PATH = '/users/me'` and `fetchUserProfile(accessToken): Promise<UserProfile>`, using the shared Axios client and the bearer token.
  - **Estimated Time**: 15 min
  - **Done when**: A unit test proves the call targets `/users/me` with the bearer header and unwraps the envelope's `data`.
  - **Implementation note - envelope unwrap at the edge**: the function returns the `UserProfile` directly, so screens and the cache never see the transport envelope. A missing token is not sent as an empty header; the caller only invokes it when a token exists.
  - **Tests**: `apps/mobile/src/api/user.spec.ts` covers the URL, the header, the resolved profile, and the rejection propagation.
  - **Verified**: `pnpm --filter @moshimoshi/mobile test` green.

- [x] **Task 6: Implement the Per-Account Profile Cache**
  - **Covers**: RF-10, RF-11, RF-12, RF-16
  - **Scope**: Add `apps/mobile/src/services/storage/profile-cache.ts` using `expo-secure-store`: `profileCacheKey(userId)`, `saveCachedProfile(profile)`, `loadCachedProfile(userId)`, `clearCachedProfile(userId)`. Validate the stored blob and its owner on read.
  - **Estimated Time**: 25 min
  - **Done when**: A saved profile is returned for its own user id, is never returned for a different user id, and unreadable content yields `null`.
  - **Implementation note - keyed and owner-checked**: entries live under `moshimoshi.profile.<userId>` and `loadCachedProfile` re-checks `parsed.userId === userId`, so a foreign or hand-edited blob cannot surface under the wrong account (RF-11). This is the concrete mechanism behind US-4.
  - **Implementation note - SecureStore, not SQLite**: the blob is not on the incoming-call path the 5 ms budget governs, and it contains no contact or blacklist data, so it is stored in secure hardware storage (RF-16) as a small key/value entry rather than a `SQLite` table.
  - **Implementation note - offline retention**: a failed `fetchUserProfile` simply never calls `saveCachedProfile`, so the previous value stays put; nothing clears the cache on an error (RF-12).
  - **Tests**: `profile-cache.spec.ts` covers save/load round-trip, the per-user key, the foreign-owner rejection, the corrupt-blob rejection, and clear.
  - **Verified**: `pnpm --filter @moshimoshi/mobile test` green.

- [x] **Task 7: Persist and Restore the Account Identifier with the Session**
  - **Covers**: RF-7, RF-8, RF-14
  - **Scope**: Extend `token-storage.ts` (`StoredTokens.userId`, `USER_ID_KEY`, `getUserId()`, `clearTokens` deletes it), `auth/session.ts` (`StoredSession.userId`, `loadSession` requires it), and `api/auth.ts` (`AuthenticatedSession.userId`). Login and Register screens persist the identifier from their respective responses.
  - **Estimated Time**: 30 min
  - **Done when**: After signing in, the stored session includes the account identifier; a cold start restores it; signing out removes credentials and identifier together.
  - **Implementation note - identifier is part of the session record**: `userId` is written in the same `saveTokens` call as the tokens, so a stored session without it is treated as incomplete and a restored session always has an owner for the cache key (RF-7, RF-8).
  - **Implementation note - sign-out is total**: `clearTokens` deletes `USER_ID_KEY` alongside the tokens (RF-14); the profile cache is keyed by the identifier and is cleared by the same sign-out flow, so a device handed to another account cannot reveal the previous one.
  - **Tests**: `token-storage.spec.ts` rewritten for the identifier; `session.spec.ts`, `LoginScreen.spec.tsx` (userId 7), `RegisterScreen.spec.tsx` (userId 1), and `api/auth.spec.ts` (userId 7) updated.
  - **Verified**: `pnpm --filter @moshimoshi/mobile test` green.

- [x] **Task 8: Rehydrate the Profile on Start in `AppNavigator`**
  - **Covers**: RF-9, RF-10, RF-12, RF-13, RF-17
  - **Scope**: In `apps/mobile/src/navigation/AppNavigator.tsx`, derive `userId` from the session, hydrate the cached profile first, then refresh from `fetchUserProfile` and re-prime the cache. Pass the number to `UserProfileScreen`, adding the `profile-virtual-number` testID.
  - **Estimated Time**: 25 min
  - **Done when**: A restored session shows the cached number immediately and updates when the backend responds; an offline or failed fetch leaves the cached number visible.
  - **Implementation note - cache first, then network**: the effect calls `loadCachedProfile(userId)` and sets state, then calls `fetchUserProfile(accessToken)` and calls `saveCachedProfile` on success. The dependency list is the primitives `[userId, accessToken]`, so the effect does not re-run on unrelated session-object identity changes.
  - **Implementation note - off the call path**: this effect runs at navigation time, never inside the local screening engine, so RF-17's budgets are untouched.
  - **Implementation note - placeholder**: `UserProfileScreen` renders `telnyxNumber ?? 'TBD'` under `profile-virtual-number`, satisfying RF-13 while the number is unassigned.
  - **Tests**: `AppNavigator.spec.tsx` covers cache-first render, the refresh call, the save-on-success, and the failed-fetch retention, with `../api/user` and `../services/storage/profile-cache` mocked.
  - **Verified**: `pnpm --filter @moshimoshi/mobile test` green.

- [x] **Task 9: Persist the Identifier on Sign-In and Registration**
  - **Covers**: RF-5, RF-7
  - **Scope**: In `LoginScreen.tsx` persist `response.data.userId`; in `RegisterScreen.tsx` persist `response.data.user.userId`; in the `AppNavigator` registration callback set `userId: registered.user.userId`.
  - **Estimated Time**: 15 min
  - **Done when**: Both entry points leave a stored session whose identifier matches the account, so the cache key is correct after either path.
  - **Implementation note - arrival shape differs**: sign-in returns the identifier at the envelope's top level, while registration nests it under `user`; both are mapped to the same `StoredSession.userId` so downstream code sees one shape.
  - **Verified**: `LoginScreen.spec.tsx` and `RegisterScreen.spec.tsx` green.

- [x] **Task 10: Documentation and Verification for Spec 010**
  - **Covers**: RF-1 through RF-18
  - **Scope**: Update Spec 002 to record that a session carries the account identifier (RF-1, RF-5, RF-22) and add this spec. Run the full gate set.
  - **Estimated Time**: 20 min
  - **Done when**: `pnpm -r typecheck`, `pnpm -r lint`, and `pnpm -r test` all pass and Spec 002 is consistent with the new session payload.
  - **Implementation note - Spec 002 cross-reference**: Spec 002 describes the token lifetimes; this spec records that the same issuance also returns the account identifier, so the two do not disagree.
  - **Verified**: API 49 suites / 669 tests, mobile 30 suites / 277 tests, `pnpm -r typecheck` and `pnpm -r lint` exit 0 (one pre-existing warning).
