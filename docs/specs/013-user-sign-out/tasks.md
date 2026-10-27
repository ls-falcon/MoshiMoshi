# Tasks: Spec 013 — User Sign-Out

Execution plan for a confirmed sign-out control on the profile screen that revokes the presented session server-side, always ends the local session, and returns the user to the initial screen.

---

### Task Dependency Graph

```
Task 1 (reusable endSession) ──┐
Task 2 (signOut API call)   ───┼──► Task 4 (wire sign-out) ──► Task 5 (tests) ──► Task 6 (gates)
Task 3 (control + dialog)   ───┘
```

---

### Task 1: Extract a reusable session-end routine in `AppNavigator`
- **Covers**: RF-6, RF-7, RF-9, RF-12
- **Scope**: In `apps/mobile/src/navigation/AppNavigator.tsx`, extract the session-ending steps currently inline in the 401 handler (`AppNavigator.tsx:143-159`) into one `endSession()` callback: set `session` null, `offer` null, `tab` `'history'`, `configRoute` `'configuration'`, `authRoute` `'initial'`, then clear the stored session and the cached profile. Call it from both the 401 handler and the sign-out action.
- **Estimated Time**: 20 min
- **Done when**: The unauthorized path (Spec 012) and the sign-out path converge on the exact same end state, with no duplicated clearing logic.
- **Implementation note - local-first**: `endSession` never awaits a network call, so it satisfies RF-12 and, on an unreachable server, still clears locally (RF-9). Clearing stays idempotent, so a repeated call is a no-op (RF-8 at the state level).
- **Implementation note - cleanup of the realtime channel**: `endSession` sets `session` to null; the existing token-change teardown closes the realtime socket (Spec 012 RF-5), so no separate close is added.
- **Verified**: `pnpm --filter @moshimoshi/mobile test` green (31 suites, 307 tests).

### Task 2: Add the sign-out API call
- **Covers**: RF-4, RF-9
- **Scope**: In `apps/mobile/src/api/auth.ts`, add `signOut(refreshToken: string)` that calls `POST /auth/logout` with `{ refreshToken }` (the route already revokes the presented token, Spec 002 RF-11) and never throws — a failed revocation is swallowed so the local sign-out proceeds.
- **Estimated Time**: 15 min
- **Done when**: A reachable server revokes the presented refresh token; an unreachable one produces no thrown error to the caller.
- **Implementation note - best-effort by design**: the server-side revoke is a courtesy to the account, not a precondition for the local sign-out; swallowing the failure is what lets RF-9 hold on the device.
- **Verified**: `pnpm --filter @moshimoshi/mobile test` green (31 suites, 307 tests).

### Task 3: Add the sign-out control and confirmation dialog
- **Covers**: RF-1, RF-2, RF-3, RF-8, RF-10, RF-11
- **Scope**: In `apps/mobile/src/screens/user/UserProfileScreen.tsx`, add a `Profile / Cerrar sesión` control (Spanish, danger styling) and a confirmation dialog with a confirm and a cancel action. Confirm invokes a new `onSignOut` prop; cancel dismisses the dialog and leaves the session and screen unchanged. Disable the control and the confirm action while a sign-out is in flight, and keep the session and screen untouched while the dialog is open.
- **Estimated Time**: 35 min
- **Done when**: The control renders on the profile screen; activating it opens the dialog; cancel changes nothing and does not call `onSignOut`; confirm calls `onSignOut` at most once.
- **Implementation note - testable dialog**: prefer an in-screen confirmation overlay with `testID`s over `Alert.alert`, so the confirm/cancel and once-only behaviour (RF-8) are assertable in `UserProfileScreen.spec.tsx` without native-alert mocking.
- **Implementation note - disabled while pending**: disabling confirm on activation is what makes a double tap a no-op (RF-8), and leaving state untouched until confirm is chosen is RF-10.
- **Verified**: `pnpm --filter @moshimoshi/mobile test` green (31 suites, 307 tests).

### Task 4: Wire the sign-out action end-to-end
- **Covers**: RF-4, RF-5, RF-6, RF-7
- **Scope**: Thread an `onSignOut` callback from `AppNavigator` through `SignedInShell` to `UserProfileScreen`. On sign-out: fire `signOut(session.refreshToken)` best-effort (do not await it before navigating), then run `endSession()`. The push-registration token removal (RF-5) is already performed by the existing `DeviceTokenSync` teardown (`device-token.service.ts` `stop()` → `clearDeviceToken`, Spec 009 RF-16), which runs when `accessToken` becomes null; no new server call is added.
- **Estimated Time**: 25 min
- **Done when**: Confirming revokes the refresh token, clears the stored session, the user id, the cached profile, and any stored offer, and renders the `UserProfileScreen`; push-token removal is observed through the existing teardown.
- **Implementation note - do not await the revoke**: awaiting the network call would delay or, offline, prevent the return to the initial screen, violating RF-12 and RF-9. The revoke is started and the local end proceeds immediately.
- **Implementation note - stored offer**: `endSession` sets `offer` null, which discards any open takeover overlay (RF-6).
- **Verified**: `pnpm --filter @moshimoshi/mobile test` green (31 suites, 307 tests).

### Task 5: Tests
- **Covers**: RF-1 through RF-12
- **Scope**: Extend the mobile suites:
  - `UserProfileScreen.spec.tsx`: the control renders; activating it opens the dialog; cancel leaves the fields and screen unchanged and never calls `onSignOut`; confirm calls `onSignOut` exactly once; a repeated confirm while pending is a no-op.
  - `apps/mobile/src/api/auth.spec.ts`: `signOut` posts to `/auth/logout` with the refresh token; a rejected request does not throw.
  - `AppNavigator.spec.tsx`: confirming sign-out clears the session, stored credentials, and cached profile and shows the initial screen; the revoke is attempted with the refresh token; a sign-out with the revoke failing still lands on the initial screen.
- **Estimated Time**: 35 min
- **Done when**: The suites prove the confirm path, the cancel path, the once-per-confirmation behaviour, and the offline-resilient path.
- **Verified**: `pnpm --filter @moshimoshi/mobile test` green (31 suites, 307 tests).

### Task 6: Gates
- **Covers**: RF-1 through RF-12
- **Scope**: Run `pnpm -r typecheck`, `pnpm -r lint`, and `pnpm -r test`.
- **Estimated Time**: 10 min
- **Done when**: All three exit 0.
- **Verified**: `pnpm -r typecheck`, `pnpm -r lint`, and `pnpm -r test` all green (shared 70, mobile 307, api 682; only the pre-existing `local-prefix-filter.spec.ts` warning remains).
