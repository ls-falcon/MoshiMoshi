# Spec 013 — User Sign-Out

## Context and Objective

The app issues a rotating session and the server already revokes a presented refresh token on sign-out (Spec 002 RF-11), but the signed-in shell exposes no user-facing control to end the session. A user who wants to leave the account on this device — before handing the phone over or simply stopping use — has no way to do so except waiting for the session to die or triggering the unauthorized-response guard of Spec 012. This specification defines a confirmed sign-out control on the profile screen that revokes the session server-side, always ends the local session, and returns the user to the initial screen.

## Users / Actors

- **Registered user**: the account holder using the signed-in shell.
- **Client application**: the mobile app that presents the control and enforces the flow.
- **Backend**: the service that revokes the session and holds the device's push-registration token.

## User Stories

- US-1: As a registered user, I want to sign out from my profile, so that my account is no longer usable on this device when I hand it over or stop using it.
- US-2: As a user who taps sign out by accident, I want to confirm or cancel, so that my session is not ended unintentionally.
- US-3: As a user who signs out while offline, I want the app to sign me out locally anyway, so that I am not trapped in a session that can no longer renew.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: THE SYSTEM shall display a sign-out control on the profile screen.
- RF-2: WHEN the user activates the sign-out control, THE SYSTEM shall display a confirmation dialog offering a confirm and a cancel action.
- RF-3: IF the user selects the cancel action, THEN THE SYSTEM shall dismiss the dialog and leave the session and the current screen unchanged.
- RF-4: WHEN the user selects the confirm action, THE SYSTEM shall revoke the presented session server-side.
- RF-5: WHEN the user selects the confirm action, THE SYSTEM shall request the removal of the device's push-registration token from the account.
- RF-6: WHEN the user selects the confirm action, THE SYSTEM shall remove the stored session credentials, the stored user identifier, the stored profile, and any stored call offer of the signed-out account from the device.
- RF-7: WHEN the user selects the confirm action, THE SYSTEM shall display the initial screen.
- RF-8: THE SYSTEM shall perform the sign-out effects at most once per confirmation, so that a repeated confirmation is a no-op.
- RF-9: IF the server-side revocation or the push-token removal cannot be completed, THEN THE SYSTEM shall still perform the local removal and display the initial screen.
- RF-10: WHILE the confirmation dialog is open, THE SYSTEM shall keep the session and the current screen unchanged.

## Non-Functional Requirements

- RF-11: THE SYSTEM shall present the sign-out control, the confirmation dialog, and any sign-out feedback in Spanish.
- RF-12: THE SYSTEM shall not block the local sign-out on the server-side revocation completing, so that an unreachable server does not delay or prevent the return to the initial screen.

## Edge Cases

- **Offline sign-out**: the revocation and the push-token removal may not reach the server; the local session ends regardless, and the stale push token is overwritten at the next sign-in.
- **Already-expired session**: the server-side revocation of an already-dead session is a harmless no-op; the local removal and the initial screen still follow.
- **Repeated confirmation**: a double activation of the confirm action performs the sign-out once.
- **Unauthorized response while the dialog is open**: the session guard of Spec 012 ends the session; both paths converge on the same result, the initial screen, and remain idempotent.
- **Active call or takeover overlay in progress**: the overlay is modal over the shell, so the control cannot be activated; no special handling is required.

## Out of Scope

- Ending sessions on other devices ("sign out everywhere"); the product model holds a single active session per account, and credential changes already revoke all sessions (Spec 002 RF-7, RF-10).
- Changing the semantics of the existing server-side sign-out route (Spec 002 RF-11 defines it; this spec only consumes it).
- Biometric or device-lock re-authentication before signing out.
- A goodbye or feedback screen beyond the return to the initial screen.
- Signing out from any screen other than the profile screen.
- A server-side session management interface.

## Completion Criteria

- Automated tests verify RF-1 through RF-12.
- A manual sign-out from the profile screen confirms, lands on the initial screen, and a relaunch shows no active session.
- A manual sign-out with the network disabled still lands on the initial screen.

## Open Questions

- None.
