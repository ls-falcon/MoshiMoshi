# Tasks: Spec 012 — Unauthenticated Session Guard

Execution plan for ending the local session and returning to the initial screen when a protected request is rejected as unauthorized, while a transport failure such as being offline leaves the session intact.

---

### Task Dependency Graph

```
Task 1 (401 sink in apiClient) ──► Task 2 (AppNavigator guard) ──► Task 3 (tests) ──► Task 4 (gates)
```

---

### Task 1: Add a single unauthorized sink to the API client
- **Covers**: RF-2, RF-7
- **Scope**: In `apps/mobile/src/api/client.ts`, register a response interceptor that invokes a module-level handler only when `error.response.status === 401`, and expose `setUnauthorizedHandler(handler | null)`.
- **Estimated Time**: 20 min
- **Done when**: A 401 triggers the handler once; a timeout, a transport error, or a 500 does not.
- **Implementation note - explicit 401 only**: a transport failure has no `response`, so `error.response?.status` is `undefined` and the handler is never invoked, which is what keeps an offline blip from signing the user out (RF-4, RF-7). Using one interceptor means every caller benefits without each screen repeating the check.
- **Verified**: `pnpm --filter @moshimoshi/mobile test` green.

### Task 2: Enforce the guard in `AppNavigator`
- **Covers**: RF-1, RF-2, RF-3, RF-5, RF-6
- **Scope**: In `AppNavigator.tsx`, keep a `sessionRef` holding the latest session, register a handler that (when a session exists) clears the session state, dismisses the offer overlay, closes the realtime channel by resetting routes to the auth flow, and clears the stored session and cached profile; register the handler in an effect and unregister it on unmount.
- **Estimated Time**: 30 min
- **Done when**: A 401 during a signed-in session returns to the initial screen and clears the stored credentials and cached profile; a 401 with no session leaves the current screen unchanged.
- **Implementation note - no-op without a session**: the handler returns early when `sessionRef.current === null`, so a rejected sign-in — also a 401 — is left for `LoginScreen` to report (RF-6).
- **Implementation note - idempotent**: clearing sets state to `null` and the route to `initial`; several concurrent 401s therefore collapse into one logout with no duplicate navigation (edge case). The realtime channel is closed by the existing token-change teardown once `session` becomes `null` (RF-5), and the offer overlay is dismissed explicitly.
- **Implementation note - sessionRef**: reading the session from a ref keeps the handler registered once for the app's lifetime instead of re-registering on every session change.
- **Verified**: `pnpm --filter @moshimoshi/mobile test` green.

### Task 3: Test the guard
- **Covers**: RF-1 through RF-7
- **Scope**: In `AppNavigator.spec.tsx`, mock `../api/client`, capture the registered handler via `setUnauthorizedHandler`, and cover: a registered session ending on a 401 (session cleared, credentials and cache cleared, back to the initial screen), the no-op when no session is present, and that a network-style error never invokes the handler.
- **Estimated Time**: 25 min
- **Done when**: The suite proves the session-ending path, the no-session no-op, and the non-session-ending transport path.
- **Verified**: `pnpm --filter @moshimoshi/mobile test` green.

### Task 4: Gates
- **Covers**: RF-1 through RF-8
- **Scope**: Run `pnpm -r typecheck`, `pnpm -r lint`, and `pnpm -r test`.
- **Estimated Time**: 10 min
- **Done when**: All three exit 0.
- **Verified**: _(pending)_
