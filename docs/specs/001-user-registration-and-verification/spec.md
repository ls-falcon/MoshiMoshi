# Spec 001 — User Registration and Phone Verification

## Context and Objective

Account creation establishes user identity and credentials, while personal telephone number verification confirms that the prospective user legitimately controls the destination number. Verification is mandatory because telephony routing forwards inbound traffic to this destination; an unverified number would allow an actor to claim another person's number. This specification defines the mobile registration and verification interfaces, user registration, phone normalization, Telnyx Verify API integration for SMS code dispatch and verification, rate limiting, and verification completion, including atomic assignment of the user's dedicated virtual number.

## Users / Actors

- **Prospective user**: a person submitting registration details to create an account.
- **Registered user**: an account holder whose personal telephone number has been verified.
- **Verification service**: Telnyx Verify API used to dispatch SMS verification codes and evaluate submitted codes.

## User Stories

- US-1: As a prospective user, I want to create an account with my email, password, and phone number, so that I can use the application.
- US-2: As a prospective user, I want to receive an SMS verification code delivered via Telnyx Verify API on my phone, so that I can prove I own the number.
- US-3: As a prospective user, I want to reset an unverified registration if I mistyped my phone number, so that I am not locked out from signing up.
- US-4: As a prospective user, I want an intuitive mobile registration and verification UI in Spanish, so that I can input my data and enter the 6-digit code easily on my phone.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN a prospective user submits a registration request containing an email address, a password, and a telephone number, THE SYSTEM shall validate input constraints and create an unverified account.
- RF-2: THE SYSTEM shall store the password only as a salted cryptographic hash.
- RF-3: WHEN a telephone number is submitted, THE SYSTEM shall normalize it to E.164 format.
- RF-4: IF a submitted telephone number cannot be parsed or converted into a valid E.164 format, THEN THE SYSTEM shall reject the registration request and report the telephone number field as invalid.
- RF-5: IF a registration request contains an email address or telephone number that belongs to an existing verified account, THEN THE SYSTEM shall return a generic acknowledgement response without disclosing whether either credential is registered.
- RF-6: IF a registration request contains an email address or telephone number belonging to a pending unverified account, THEN THE SYSTEM shall cancel the prior unverified account and proceed with creating the new registration.
- RF-7: WHEN an unverified account is created, THE SYSTEM shall initiate a 6-digit SMS verification code dispatch via the Telnyx Verify API to the normalized destination number.
- RF-8: THE SYSTEM shall record each verification dispatch attempt, including the timestamp, Telnyx verification ID, and delivery status returned by Telnyx Verify API.
- RF-9: Code validity duration (10 minutes) and maximum attempt limits are governed by the Telnyx Verify API service configuration profile.
- RF-10: WHEN a verification code is submitted for an unverified account, THE SYSTEM shall evaluate the code using the Telnyx Verify API action endpoint (`by_phone_number/actions/verify`).
- RF-11: IF Telnyx Verify API returns `status: 'accepted'`, THEN THE SYSTEM shall mark the account as verified, atomically assign a dedicated Telnyx virtual number from inventory, and return an authenticated session containing access/refresh tokens and the assigned virtual number.
- RF-12: IF Telnyx Verify API rejects the code as invalid or expired, THEN THE SYSTEM shall reject the attempt and return a localized Spanish validation error to the client.
- RF-13: IF Telnyx Verify API reports that the maximum verification attempt limit has been reached, THEN THE SYSTEM shall invalidate the active verification session and require a new code dispatch.
- RF-14: IF more than 3 verification codes are requested for an account within a rolling 60-minute window, THEN THE SYSTEM shall reject subsequent code requests until the rolling window clears.
- RF-15: IF an account remains unverified for 24 consecutive hours, THEN THE SYSTEM shall evaluate the account as expired at request-time and via background cleanup, releasing its email address and telephone number for re-registration.
- RF-16: IF a user attempts to sign in while the account is unverified, THEN THE SYSTEM shall verify credentials first and, if valid, refuse access while reporting that verification is incomplete.
- RF-17: IF the Telnyx Verify API fails to accept a verification dispatch request, THEN THE SYSTEM shall record the delivery failure and allow the user to retry requesting a code within the limits of RF-14.
- RF-18: WHEN an account is verified, THE SYSTEM shall mark all pending Telnyx verification sessions for that user as completed.
- RF-19: THE SYSTEM shall not disclose the telephone number of any account to another user.
- RF-20: THE SYSTEM shall provide a mobile registration screen with input fields for email, password, and telephone number, displaying real-time field validation and localized Spanish labels.
- RF-21: THE SYSTEM shall provide a mobile verification screen displaying a 6-digit PIN entry, a 10-minute countdown timer, a resend code button, and a reset registration option.
- RF-22: WHEN verification completes successfully on the mobile client, THE SYSTEM shall persist credentials securely and navigate directly to the application dashboard.

## Non-Functional Requirements

- RF-23: THE SYSTEM shall transmit all registration and verification data over TLS 1.3 or higher.
- RF-24: THE SYSTEM shall not expose Master Telnyx API keys or Telnyx Verify Profile IDs in any client-held code, configuration, or response payload.
- RF-25: THE SYSTEM shall delegate code generation, storage, expiration, and verification matching to Telnyx Verify API, persisting only Telnyx verification session IDs and status logs in server database tables.
- RF-26: THE SYSTEM shall present all client-facing UI messages, input validation errors, and screen layouts in Spanish, while preserving English for internal error codes, database schemas, and API telemetry.

## Edge Cases

- **Phone number submitted with spaces, parentheses, or national prefixes**: The system normalizes the string to E.164 under RF-3 before validation and duplicate checks.
- **Concurrent registration submissions with duplicate values**: Database unique constraints enforce uniqueness atomically; any secondary transaction receives a generic acknowledgement under RF-5.
- **Telnyx Verify API transient error**: Caught under RF-17; recorded in delivery log and user receives a Spanish retry message.
- **Multiple codes requested before entering one**: Telnyx Verify API evaluates the active verification session for the destination number; successful verification of the current code completes the flow under RF-11.
- **Attempt limit exhausted on Telnyx Verify API**: Returns maximum attempt status under RF-13; user must tap "Reenviar código" to trigger a new verification dispatch.
- **Mistyped phone number during sign-up**: The prospective user can tap reset on the verification screen or submit a new registration with the corrected number under RF-6, cancelling the prior unverified account without waiting 24 hours.
- **Verification attempted past 24 hours**: Evaluated at request time under RF-15; the account is rejected as expired even if the background cleanup worker has not yet completed.

## Out of Scope

- Password reset and account recovery workflows.
- Email address verification workflows.
- Updating or replacing the telephone number of an already verified account.
- Multi-factor authentication during routine sign-in.

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-26 with Telnyx Verify API mocked/stubbed.
- End-to-end mobile flow passes: user enters details in `RegisterScreen`, Telnyx Verify API dispatches SMS, user enters 6-digit code, Telnyx Verify API confirms `status: 'accepted'`, account reaches verified status, and user is navigated to dashboard with assigned virtual number and active tokens.
- Invalid codes return Spanish error feedback; Telnyx Verify rate limits enforce the 3-per-hour request boundary.
- Input normalization handles varied international formats into E.164.

## Open Questions

- None.
