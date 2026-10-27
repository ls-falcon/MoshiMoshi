# Spec 002 — User Authentication

## Context and Objective

Account creation and phone verification establish an identity in Spec 001. This specification defines how a verified user authenticates via the mobile application, receives a session, maintains persistent access through rotating refresh tokens, and terminates sessions upon sign-out. The architecture separates short-lived stateless access tokens from revocable, hash-stored refresh tokens to minimize the blast radius of token compromise and enable centralized revocation.

## Users / Actors

- **Registered user**: an account holder whose account is active and whose phone number is verified.
- **Client application**: the mobile application storing session tokens securely and presenting them for API requests.
- **Authentication service**: the backend identity provider issuing, verifying, and revoking tokens.

## User Stories

- US-1: As a registered user, I want to sign in with my email and password, so that I can access my calls and configuration.
- US-2: As a registered user, I want my session to remain active without re-entering credentials every few minutes, so that I have a seamless mobile experience.
- US-3: As a registered user, I want to sign out, so that my session credentials stored on this device can no longer access my account.
- US-4: As a registered user, I want an intuitive sign-in screen in Spanish, so that I can easily enter my credentials and understand any error or lockout messages.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN a registered user submits valid credentials for an active, verified account, THE SYSTEM shall return the account identifier together with an access token with a 15-minute lifetime and a rotating refresh token with a 7-day lifetime.
- RF-2: THE SYSTEM shall store no access tokens in persistence and shall store only a cryptographic hash of each issued refresh token.
- RF-3: WHEN an access token is presented for a protected request, THE SYSTEM shall authorize the request if the token signature is valid and the token has not expired.
- RF-4: IF an access token is expired, malformed, or missing, THEN THE SYSTEM shall reject the request with an unauthorized error without disclosing internal token validation details.
- RF-5: WHEN a valid, unexpired, and unrevoked refresh token is presented for session renewal, THE SYSTEM shall return the same account identifier together with a new 15-minute access token and a new 7-day rotating refresh token.
- RF-6: WHEN a refresh token is successfully used for renewal, THE SYSTEM shall revoke the presented refresh token and record the revocation timestamp.
- RF-7: IF a previously revoked refresh token is presented for renewal, THEN THE SYSTEM shall reject the request and immediately revoke all existing refresh tokens belonging to that account.
- RF-8: IF sign-in credentials do not match an existing account, THEN THE SYSTEM shall reject the session request without disclosing whether the email address or password was invalid.
- RF-9: IF valid credentials belong to an unverified account, THEN THE SYSTEM shall reject the session request and report that phone verification is incomplete.
- RF-10: IF an account is inactive, THEN THE SYSTEM shall reject sign-in attempts and revoke all outstanding refresh tokens for that account.
- RF-11: WHEN a user signs out by presenting a refresh token, THE SYSTEM shall revoke the presented refresh token and record the revocation timestamp.
- RF-12: IF 5 consecutive failed sign-in attempts occur for an account, THEN THE SYSTEM shall lock sign-in for that account for 15 minutes.
- RF-13: WHEN a successful sign-in occurs, THE SYSTEM shall reset the failed sign-in attempt counter for that account to zero.
- RF-14: THE SYSTEM shall record the account identifier, timestamp, and token issuance type for every session creation and renewal event.
- RF-15: THE SYSTEM shall provide a mobile sign-in screen with inputs for email and password, password visibility toggle, and Spanish error alerts.
- RF-16: WHERE an account is temporarily locked, THE SYSTEM shall display the remaining lock duration countdown in Spanish on the sign-in screen.
- RF-17: WHEN sign-in succeeds on the mobile client, THE SYSTEM shall persist credentials in secure hardware storage and navigate directly to the application dashboard.

## Non-Functional Requirements

- RF-18: THE SYSTEM shall transmit all authentication payloads over TLS 1.3 or higher.
- RF-19: THE SYSTEM shall validate access tokens statelessly without querying the database for identity confirmation on every protected request.
- RF-20: THE SYSTEM shall never log submitted passwords, credentials, or plaintext refresh tokens in diagnostics or application logs.
- RF-21: THE SYSTEM shall present all client-facing UI messages, input validation errors, and screen layouts in Spanish, while preserving English for internal error codes, database schemas, and API telemetry.
- RF-22: WHERE a client stores session tokens, THE SYSTEM shall mandate storage of the tokens and the account identifier within the platform's secure hardware-backed storage (`expo-secure-store`).

## Edge Cases

- **Concurrent refresh token presentation**: If two requests submit the same refresh token concurrently, the first to commit succeeds and revokes the token; the second triggers reuse detection under RF-7 and invalidates all account tokens.
- **Access token valid while refresh token expires**: The access token remains usable for up to 15 minutes; upon expiration, renewal is rejected under RF-5 and the user must sign in again.
- **Account deactivated while an access token is live**: The client cannot renew tokens once the 15-minute access token expires because all refresh tokens are revoked under RF-10.
- **Clock skew during access token verification**: Standard JWT validation applies up to 30 seconds of leeway for clock drift when evaluating expiration claims.
- **Sign-in attempts during lockout**: Any attempt during the 15-minute lockout window is rejected immediately without verifying password hashes.

## Out of Scope

- Account registration and telephone verification (specified in Spec 001).
- Password reset, forgot-password, and account recovery workflows.
- Biometric authentication logic on the mobile device (handled by the local OS).
- Device fingerprinting and granular per-device session management tables.

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-22.
- Verified user signs in successfully via `LoginScreen` and receives a 15-minute access token and 7-day refresh token.
- Protected endpoints accept valid access tokens without database roundtrips and reject expired or altered tokens.
- Refresh token rotation works atomically; presenting a consumed refresh token revokes all account sessions.
- 5 consecutive failed attempts lock the account for 15 minutes and render lockout timer on mobile screen.
- Sign-in and renewal responses carry the account identifier, and the mobile client persists it with the session tokens (Spec 010).
- Signing out invalidates the refresh token on the backend and clears secure device storage.

## Open Questions

- None.
