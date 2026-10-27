# Tasks: Spec 011 — User Names and Profile Editing

Execution plan for capturing a first and last name at registration, returning them as part of the account profile, and persisting later edits made from the profile screen.

---

### Task Dependency Graph

```
Task 1 (Prisma columns) ──► Task 4 (Register persists names) ─┐
Task 2 (Shared contract) ──► Task 4 ───────────────────────────┼─► Task 10 (Tests + gates)
Task 3 (PersonName decorator) ─► Tasks 4, 5                    │
Task 5 (PATCH /users/me) ─────────────────────────────────────┤
Task 6 (Mobile API) ──► Task 8 (UserProfileScreen) ──► Task 9 (AppNavigator) ─┘
Task 7 (RegisterScreen) ───────────────────────────────────────┘
```

---

### Task 1: Add the name columns to `User`
- **Covers**: RF-2, RF-4
- **Scope**: Add `first_name` and `last_name` (`String @default("")`) to the `User` model in `apps/api/prisma/schema.prisma`, and write migration `20261014000000_add_user_names/migration.sql` adding both columns with an empty-string default.
- **Estimated Time**: 15 min
- **Done when**: The migration applies over existing rows without a NULL, and Prisma types expose both fields.
- **Implementation note - empty-string default is not a valid state**: the `@default("")` exists so the `NOT NULL` columns can be added to a populated table; the DTOs reject blank names, so a stored `""` can only be a pre-migration account. It is never produced by registration or profile update.
- **Verified**: `pnpm --filter @moshimoshi/api exec prisma validate` green.

### Task 2: Extend the shared profile contract
- **Covers**: RF-4, RF-5
- **Scope**: Add `firstName` and `lastName` to `UserProfile`, add `UserProfileUpdate { firstName; lastName }`, and export both from `packages/shared/src/index.ts`.
- **Estimated Time**: 10 min
- **Done when**: Both apps import the same names shape from `@moshimoshi/shared`; no field is declared twice.
- **Implementation note - one contract**: the update payload is a distinct type from the profile rather than a `Partial<UserProfile>`, so a client cannot send `userId`/`telnyxNumber` and the update surface stays exactly two fields (AGENTS.md 2.7).
- **Verified**: `pnpm --filter @moshimoshi/shared exec tsc --noEmit` green.

### Task 3: Share one name-validator across the DTOs
- **Covers**: RF-1, RF-3, RF-10, RF-11
- **Scope**: Add `apps/api/src/common/person-name.decorator.ts` exporting `PERSON_NAME_MAX_LENGTH = 50` and an `IsPersonName(label)` decorator stack: `@Transform` trim, `@IsNotEmpty` and `@MaxLength(50)` with Spanish messages.
- **Estimated Time**: 20 min
- **Done when**: A blank name fails as "requerido", a 51-char name fails as "no puede tener más de 50 caracteres", and a trimmed 50-char name passes.
- **Implementation note - trim before validate**: `@Transform` runs before validation, so a whitespace-only name fails `@IsNotEmpty` rather than being stored as spaces (RF-10). Case and internal characters are untouched (RF-11).
- **Tests**: exercised through `register-user.dto.spec.ts` and the PATCH unit tests.
- **Verified**: `pnpm --filter @moshimoshi/api test` green.

### Task 4: Capture names at registration
- **Covers**: RF-1, RF-2, RF-3
- **Scope**: Add `firstName`/`lastName` to `RegisterUserDto` and `RegisteredUserDto`; persist the trimmed values in `registration.service.ts` and return them in the registration response.
- **Estimated Time**: 20 min
- **Done when**: A registration without a name is a 400 with a Spanish message and no row; a valid one stores and echoes both names.
- **Implementation note - single write point**: the names are written in the same `user.create` as email and password, so an account never exists without them.
- **Tests**: `register-user.dto.spec.ts`, `registration.service.spec.ts`, and `test/auth/registration.e2e-spec.ts` updated.
- **Verified**: `pnpm --filter @moshimoshi/api test` and `test:e2e` green.

### Task 5: Expose `PATCH /users/me`
- **Covers**: RF-5, RF-6, RF-7
- **Scope**: Add `apps/api/src/modules/user/dto/update-profile.dto.ts` (the shared name stack), `UserService.updateProfile(userId, firstName, lastName)` (verify the account exists, write the two columns, return the re-read profile), and a `PATCH me` handler on `UserController` guarded by `JwtAuthGuard`.
- **Estimated Time**: 25 min
- **Done when**: An authenticated request with valid names returns the updated profile envelope; a blank name is a Spanish 400 with the stored values unchanged; an unauthenticated request is 401 and writes nothing.
- **Implementation note - subject, not body**: the handler keys the write to the token subject, so a client can only change its own names. `updateProfile` reads the account first so a deleted account throws the same `NotFoundException('La cuenta no existe.')` as `getProfile` and no write is attempted.
- **Tests**: `user.service.spec.ts` and `user.controller.spec.ts` cover the write, the scoped subject, the re-read, and the not-found branch.
- **Verified**: `pnpm --filter @moshimoshi/api test` green.

### Task 6: Mobile profile update call
- **Covers**: RF-5, RF-8
- **Scope**: Add `updateUserProfile(accessToken, update)` to `apps/mobile/src/api/user.ts` (PATCH `/users/me` with the bearer token, unwrapping the envelope), and add the names to the `RegisteredUser` contract in `apps/mobile/src/api/auth.ts`.
- **Estimated Time**: 15 min
- **Done when**: A unit test proves the PATCH targets `/users/me` with the bearer header and returns the stored profile.
- **Tests**: `apps/mobile/src/api/user.spec.ts` and `api/auth.spec.ts` updated.
- **Verified**: `pnpm --filter @moshimoshi/mobile test` green.

### Task 7: Collect names in `RegisterScreen`
- **Covers**: RF-1, RF-3, RF-12
- **Scope**: Add first/last name inputs to `RegisterScreen.tsx` (testIDs `register-firstname-input`, `register-lastname-input`, errors `register-firstname-error`, `register-lastname-error`); add name validation to `registerValidation.ts` and include both in the submitted payload.
- **Estimated Time**: 25 min
- **Done when**: Submitting an empty form shows "El nombre es requerido" / "Los apellidos son requeridos" and does not call the API; a valid form submits both names.
- **Implementation note - mirror the server**: `MAX_NAME_LENGTH = 50` and the messages match the API's, so a value that passes locally cannot be rejected with different wording on the network leg.
- **Tests**: `registerValidation.spec.ts` and `RegisterScreen.spec.tsx` updated.
- **Verified**: `pnpm --filter @moshimoshi/mobile test` green.

### Task 8: Make the profile screen editable
- **Covers**: RF-8, RF-9, RF-12
- **Scope**: Rewrite `UserProfileScreen.tsx` to hold the names in state, save them via `updateUserProfile`, show a Spanish confirmation ("Cambios guardados"), surface failures, and call `onProfileUpdated` with the stored profile. TestIDs: `profile-name-input`, `profile-lastname-input`, `profile-save-button`, `profile-save-spinner`, `profile-save-error`.
- **Estimated Time**: 30 min
- **Done when**: Editing a name and saving persists it; a blank or 51-char name is rejected before the request; a failed save keeps the last value and shows why.
- **Implementation note - kept in step**: two `useEffect`s resync the fields when the props change, because the profile is cache-first then refreshed, so the stored value can arrive after mount.
- **Tests**: `apps/mobile/src/screens/user/UserProfileScreen.spec.tsx` covers the round-trip, the confirmation, the local rejections, the error mapping, the no-token guard, and the in-flight spinner.
- **Verified**: `pnpm --filter @moshimoshi/mobile test` green.

### Task 9: Re-prime the profile in `AppNavigator`
- **Covers**: RF-4, RF-8
- **Scope**: Add `firstName`/`lastName` to `DashboardSession`, add an `applyProfile(session, profile)` helper, seed the names from the registration response, refresh the cache on `onProfileUpdated`, and require the names in the `profile-cache.ts` validator.
- **Estimated Time**: 20 min
- **Done when**: The profile screen shows the account's names on cold start and updates immediately after a save.
- **Implementation note - overwrite, not merge**: `applyProfile` returns a new session object with the stored profile fields, so the realtime effect (which depends on the tokens) is not disturbed by a name change.
- **Tests**: `AppNavigator.spec.tsx` and `profile-cache.spec.ts` updated.
- **Verified**: `pnpm --filter @moshimoshi/mobile test` green.

### Task 9b: Keep the `User` table documentation in step
- **Covers**: RF-2, RF-4
- **Scope**: Add `first_name` and `last_name` to the `User` table in AGENTS.md §5.
- **Estimated Time**: 5 min
- **Done when**: AGENTS.md §5 lists both columns and matches the Prisma schema.
- **Verified**: reviewed against `schema.prisma`.

### Task 10: Gates
- **Covers**: RF-1 through RF-12
- **Scope**: Run `pnpm -r typecheck`, `pnpm -r lint`, and `pnpm -r test`.
- **Estimated Time**: 15 min
- **Done when**: All three exit 0.
- **Verified**: _(pending)_
