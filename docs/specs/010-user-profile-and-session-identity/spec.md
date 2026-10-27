# Spec 010 — User Profile Retrieval and Session Identity

## Context and Objective

Account registration (Spec 001) assigns a Telnyx virtual number and authentication (Spec 002) establishes a session, but the assigned number was only known at the instant of registration. After a cold start or a routine sign-in the mobile client had no way to read it back, so the profile screen showed a placeholder instead of the number people can actually reach the user on. This specification defines how an authenticated client retrieves its account profile — identifier, email, and assigned virtual number — and how a session is bound to the account it belongs to, so per-account local state can be cached, restored, and validated on the device without ever making the client the authority on the number.

## Users / Actors

- **Registered user**: an authenticated account holder entitled to view their own profile.
- **Client application**: the mobile app that displays the profile, caches it locally, and restores it on start.
- **Profile service**: the backend component that returns the account's own profile and guards it with the session.

## User Stories

- US-1: As a registered user, I want the app to show my assigned virtual number after I reopen it, so that I always know the number people can use to reach me.
- US-2: As a registered user signing in on a new device, I want my assigned number shown without any extra action, so that I never see a placeholder I cannot act on.
- US-3: As a registered user, I want my last known profile available when the network is down, so that the screen does not go blank during an outage.
- US-4: As a user sharing a device with another account, I want my cached profile never shown to a different account, so that no account data leaks between users.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN an authenticated user requests their profile, THE SYSTEM shall return the account identifier, email address, and assigned virtual number.
- RF-2: IF a profile request presents no valid access token, THEN THE SYSTEM shall reject it with an unauthorized error and return no profile data.
- RF-3: IF the authenticated account no longer exists, THEN THE SYSTEM shall reject the profile request with a not-found error.
- RF-4: THE SYSTEM shall never include the device push token in any profile response.
- RF-5: WHEN a session is issued at sign-in, THE SYSTEM shall return the account identifier together with the session credentials.
- RF-6: WHEN a session is renewed, THE SYSTEM shall return the same account identifier together with the new session credentials.
- RF-7: WHEN the mobile client receives a session, THE SYSTEM shall persist the account identifier in secure hardware storage alongside the session credentials.
- RF-8: WHEN the mobile client starts with a stored session, THE SYSTEM shall restore the account identifier together with the session credentials.
- RF-9: WHEN the mobile client has a restored session, THE SYSTEM shall display the stored profile belonging to that account identifier before requesting it from the backend.
- RF-10: WHEN the mobile client successfully retrieves the profile, THE SYSTEM shall store the profile locally keyed by the account identifier.
- RF-11: IF the locally stored profile does not belong to the restored account identifier, THEN THE SYSTEM shall disregard it.
- RF-12: IF the profile retrieval fails, THEN THE SYSTEM shall retain and display the last stored profile for that account instead of clearing it.
- RF-13: WHILE no virtual number is assigned to the account, THE SYSTEM shall display a placeholder in place of the number.
- RF-14: WHEN the mobile client signs out, THE SYSTEM shall remove the stored session credentials and the account identifier together.

## Non-Functional Requirements

- RF-15: THE SYSTEM shall transmit profile payloads only over TLS 1.3 or higher and only to the holder of a valid access token.
- RF-16: THE SYSTEM shall store the cached profile only within the platform's secure hardware-backed storage.
- RF-17: THE SYSTEM shall keep profile retrieval off the incoming-call evaluation path, so it never consumes the 300 ms normative-filter or the 5 ms contact-lookup budgets.
- RF-18: THE SYSTEM shall present all client-facing profile labels and error messages in Spanish, while preserving English for internal codes and telemetry.

## Edge Cases

- **No virtual number assigned yet**: the profile returns a null number and the client shows a placeholder until one is assigned.
- **Corrupted cache contents**: a stored profile that cannot be read or does not match the expected shape is treated as absent.
- **Profile request while offline**: the last stored profile for the account remains displayed and is not cleared.
- **Stored profile owned by a different account**: it is disregarded and the profile is re-fetched for the restored account.
- **Account removed between sign-in and the profile request**: the request is rejected with a not-found error and no profile data is returned.

## Out of Scope

- Editing profile fields (display name, last name, email change, password change).
- Reassigning, releasing, or otherwise changing the virtual number from the client.
- Multi-device profile synchronization or conflict resolution.
- Uploading contacts, whitelist, or blacklist (forbidden by the constitution).
- Any profile field beyond the identifier, email address, and assigned virtual number.

## Completion Criteria

- Automated tests verify RF-1 through RF-18.
- A cold start with a stored session renders the assigned virtual number instead of a placeholder.
- A failed profile fetch leaves the previously stored number visible.
- A stored profile for account A is never displayed while signed in as account B.

## Open Questions

- None.
