# Spec 001 — User Registration and Session Issuance

## Context and Objective

Account creation establishes the user's identity, credentials and the virtual number that receives their calls. Registration is a single request: the account is created, a number is claimed from the inventory, and a session is issued immediately.

**Phone ownership is not verified.** The directory keeps its original name for link stability, but the Telnyx Verify SMS flow this spec once required was removed on 2026-11-01: at roughly $0.24 per message, every registration carried a cost the MVP cannot absorb. The consequence is stated plainly rather than hidden: an email address and a telephone number are not proven to belong to whoever submits them, so a person can register someone else's number and prevent the rightful owner from claiming it. The per-IP throttle in RF-11 is the only brake on automated abuse, because every successful registration permanently consumes one number from the pool.

This specification defines registration, phone normalization, duplicate handling, atomic number assignment, session issuance and the mobile registration screen. Session renewal, rotation and revocation belong to Spec 002.

## Users / Actors

- **Prospective user**: a person submitting registration details to create an account.
- **Registered user**: an account holder with an assigned virtual number and a valid session.
- **Number inventory**: the pre-allocated pool of virtual numbers a registration draws from.

## User Stories

- US-1: As a prospective user, I want to create an account with my email, password, name and phone number in one step, so that I can start receiving calls immediately.
- US-2: As a prospective user, I want a clear Spanish form with field-level validation, so that I can correct mistakes before submitting.
- US-3: As a registered user, I want my session to survive the access-token lifetime, so that I am not signed out fifteen minutes after registering.
- US-4: As an existing account holder, I want a duplicate registration attempt neither to expose my account nor to overwrite it.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN a prospective user submits a registration request containing an email address, a password, a first name, a last name and a telephone number, THE SYSTEM shall validate the input constraints and create the account in a single request.
- RF-2: THE SYSTEM shall store the password only as a salted cryptographic hash.
- RF-3: WHEN a telephone number is submitted, THE SYSTEM shall normalize it to E.164 format before storage and comparison.
- RF-4: IF a submitted telephone number cannot be parsed or converted into a valid E.164 format, THEN THE SYSTEM shall reject the registration request and report the telephone number field as invalid in Spanish.
- RF-5: IF a registration request contains an email address or telephone number that belongs to an existing account, THEN THE SYSTEM shall return the same generic acknowledgement, without a session and without disclosing which credential is registered.
- RF-6: THE SYSTEM shall not modify, replace or delete an existing account when a duplicate registration is submitted.
- RF-7: WHEN the account is created, THE SYSTEM shall atomically assign one dedicated virtual number from the inventory, ensuring no two accounts share a number.
- RF-8: IF no virtual number is available, THEN THE SYSTEM shall leave no account behind and return a Spanish error explaining that the inventory is exhausted.
- RF-9: WHEN registration succeeds, THE SYSTEM shall return an authenticated session containing an access token, a refresh token and the assigned virtual number.
- RF-10: THE SYSTEM shall persist the refresh token issued at registration so it can be redeemed under the rotation rules of Spec 002.
- RF-11: IF a client IP exceeds the registration throttle, THEN THE SYSTEM shall reject the request with a Spanish 429 before creating an account or claiming a number.
- RF-12: THE SYSTEM shall not disclose the telephone number of any account to another user.
- RF-13: THE SYSTEM shall provide a mobile registration screen with fields for first name, last name, email, password and telephone number, with a country calling code selector and real-time field validation in Spanish.
- RF-14: WHEN registration succeeds on the mobile client, THE SYSTEM shall persist the session securely and navigate directly to the application dashboard.
- RF-15: THE SYSTEM shall transmit all registration data over TLS 1.3 or higher.
- RF-16: THE SYSTEM shall not expose the Master Telnyx API key in any client-held code, configuration or response payload.
- RF-17: THE SYSTEM shall present all client-facing UI messages and validation errors in Spanish, while preserving English for internal error codes, database schemas and API telemetry.
- RF-18: IF two registration requests race for the same email or telephone number, THEN THE SYSTEM shall enforce uniqueness through database constraints and answer the loser with the same generic acknowledgement as RF-5.

## Non-Functional Requirements

- RF-19: THE SYSTEM shall complete a successful registration, including the number claim, within the existing API request budget and without leaving a partially built account on failure.
- RF-20: THE SYSTEM shall record the account creation instant and the issuance instant of the initial refresh token.

## Edge Cases

- **Phone number submitted with spaces, parentheses or a national prefix**: normalized to E.164 under RF-3 before validation and duplicate checks.
- **Concurrent submissions with duplicate values**: unique constraints decide the winner; the other request receives the generic acknowledgement (RF-5, RF-18).
- **Number inventory exhausted**: the created account is rolled back so a retry can succeed (RF-8).
- **Mistyped phone number**: accepted as submitted, because ownership is not verified. Correcting it after registration is out of scope for this spec.
- **Duplicate email and phone at once**: the same generic acknowledgement, with no clue about which one collided (RF-5).
- **Automated registration**: throttled per IP (RF-11), since each success consumes a pool number.

## Out of Scope

- Phone number ownership verification (SMS, call-back or any other proof). This is a known, accepted risk of the MVP and a candidate for a future specification.
- Cancelling or expiring an unverified registration, because there is no unverified state.
- Password reset and account recovery.
- Email address verification.
- Updating or replacing the telephone number of an existing account.
- Multi-factor authentication during routine sign-in.
- Recovering a number that someone else registered.

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-20.
- End-to-end: a request to `POST /auth/register` creates the account, assigns a number and returns a session; redeeming its refresh token at `POST /auth/refresh` succeeds and rotates it.
- A duplicate email and a duplicate telephone number both answer with the same generic acknowledgement and no session.
- An exhausted inventory leaves no account behind.
- Input normalization handles varied international formats into E.164.
- The mobile screen validates every field in Spanish and navigates to the dashboard with the stored session.

## Open Questions

- None. Phone verification is deliberately deferred; if it returns, it needs its own specification rather than a silent reinstatement here.
