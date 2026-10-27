# Spec 012 — Unauthenticated Session Guard

## Context and Objective

The signed-in shell must never be shown without an authenticated session. The app already renders the auth flow while no session is in memory, but an access token can expire or be revoked while the app is open, and a protected call then fails with an unauthorized response without returning the user to the start of the flow. This specification defines that any unauthenticated condition sends the user back to the initial screen and discards the local session, while a transport failure such as being offline does not sign the user out.

## Users / Actors

- **Registered user**: an authenticated account holder using the signed-in screens.
- **Client application**: the mobile app that holds the session and enforces the guard.

## User Stories

- US-1: As a user whose session is no longer valid, I want to be returned to the start screen, so that I am not left on a screen that cannot load anything.
- US-2: As a user who is temporarily offline, I want to stay signed in, so that a network blip does not force me to log in again.
- US-3: As a user who has not signed in, I want to reach only the start, sign-in, and registration screens, so that account screens are never exposed without a session.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHILE no session is present, THE SYSTEM shall display only the initial, sign-in, or registration screen.
- RF-2: IF a request to a protected endpoint is rejected as unauthorized, THEN THE SYSTEM shall end the local session and display the initial screen.
- RF-3: WHEN the local session ends because a request was rejected as unauthorized, THE SYSTEM shall remove the stored session credentials and the stored profile from the device.
- RF-4: IF a request fails without reaching the server, THEN THE SYSTEM shall keep the session and shall not display the initial screen.
- RF-5: WHEN the local session ends, THE SYSTEM shall close any open realtime channel and dismiss any offer overlay.
- RF-6: IF a request is rejected as unauthorized while no session is present, THEN THE SYSTEM shall leave the current screen unchanged.

## Non-Functional Requirements

- RF-7: THE SYSTEM shall treat only an explicit unauthorized response as session-ending, and shall never treat a transport failure, a timeout, or a server error as session-ending.
- RF-8: THE SYSTEM shall present the initial screen and any messages on it in Spanish.

## Edge Cases

- **Several concurrent unauthorized responses**: the session is ended once and the result is idempotent.
- **Unauthorized sign-in attempt**: a rejected sign-in with no session present leaves the sign-in screen to show its own error.
- **Token expired on cold start**: the first protected call is rejected and the user lands on the initial screen.
- **Unauthorized background call**: a best-effort call that is rejected as unauthorized still ends the session.

## Out of Scope

- Automatic refresh-token renewal on an unauthorized response.
- A user-facing sign-out control. *(Superseded by Spec 013, which defines the profile-screen sign-out control; Spec 012 remains the authority for the unauthorized-response guard.)*
- Biometric or device-lock re-authentication.
- Server-side session revocation management UI.

## Completion Criteria

- Automated tests verify RF-1 through RF-8.
- An unauthorized response during a signed-in session returns the user to the initial screen and clears stored credentials.
- A simulated network failure leaves the user signed in and on the same screen.

## Open Questions

- None.
