# Spec 011 — User Names and Profile Editing

## Context and Objective

Registration currently captures an email, a password, and a telephone number, and the profile screen shows empty Nombre and Apellidos fields whose save is local-only. This specification gives every account a first name and a last name captured at registration, returns them as part of the account profile, and lets the signed-in user change them with the change persisted on the account. The name is descriptive account data only; it is never used for routing, matching, or call evaluation.

## Users / Actors

- **New user**: a person creating an account, who supplies first and last name.
- **Registered user**: an authenticated account holder viewing or editing their own profile.
- **Client application**: the mobile app that collects, displays, and submits the names.
- **Profile service**: the backend component that stores and returns the names.

## User Stories

- US-1: As a new user, I want to enter my first and last name when creating my account, so that my profile identifies me.
- US-2: As a registered user, I want to see my first and last name on my profile, so that I can confirm they are correct.
- US-3: As a registered user, I want to change my first and last name and have the change saved, so that my profile stays accurate.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN a registration is submitted, THE SYSTEM shall require a first name and a last name of 1 to 50 characters each.
- RF-2: WHEN a registration is submitted with valid names, THE SYSTEM shall store the first and last name on the account after removing leading and trailing whitespace.
- RF-3: IF a registration is submitted with a missing, blank, or longer-than-50-character first or last name, THEN THE SYSTEM shall reject it with a Spanish validation error and create no account.
- RF-4: WHEN an authenticated user requests their profile, THE SYSTEM shall return their first and last name.
- RF-5: WHEN an authenticated user submits a first and last name of 1 to 50 characters, THE SYSTEM shall store the trimmed values on their account and return the updated profile.
- RF-6: IF an authenticated profile update carries a missing, blank, or longer-than-50-character name, THEN THE SYSTEM shall reject it with a Spanish validation error and leave the stored values unchanged.
- RF-7: IF an unauthenticated client submits a profile update, THEN THE SYSTEM shall reject it with an unauthorized error and change nothing.
- RF-8: WHEN the mobile client receives an updated profile, THE SYSTEM shall display the new names and refresh the stored profile for that account.
- RF-9: WHEN the mobile client displays the profile, THE SYSTEM shall show the account's stored first and last name in editable fields.

## Non-Functional Requirements

- RF-10: THE SYSTEM shall trim leading and trailing whitespace from a submitted name before storing it.
- RF-11: THE SYSTEM shall preserve the characters and case of a name apart from trimming.
- RF-12: THE SYSTEM shall present name field labels, validation messages, and the save confirmation in Spanish.

## Edge Cases

- **Boundary length**: a name of exactly 50 characters is accepted; 51 is rejected.
- **Internal spaces**: spaces inside a name are preserved (`"Juan Carlos"` is stored intact).
- **Whitespace-only**: a name made only of spaces is treated as blank and rejected.
- **Accented and non-Latin characters**: names are stored and returned without transliteration.
- **Offline profile update**: a profile update that cannot reach the server fails and the last displayed name remains shown.

## Out of Scope

- Changing the account email or password.
- Uniqueness, search, or matching by name.
- Titles, prefixes, middle names, or per-locale name formats.
- Uploading contacts, whitelist, or blacklist.

## Completion Criteria

- Automated tests verify RF-1 through RF-12.
- A user registers with a first and last name, sees both on the profile, edits them, and the change persists after a restart.

## Open Questions

- None.
