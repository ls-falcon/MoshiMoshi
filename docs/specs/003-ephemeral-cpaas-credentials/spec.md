# Spec 003 — Ephemeral Telephony Credentials

## Context and Objective

The mobile application establishes bidirectional WebRTC/SIP audio sessions with Telnyx to participate in live call screening, audio monitoring, and voice interventions. The master telephony credential (Telnyx API Key) grants full administrative and calling privileges across the entire account. Exposing this secret on mobile devices would risk full account compromise. This specification defines how authenticated clients request, receive, and use scoped, short-lived ephemeral credentials without ever exposing master secrets.

## Users / Actors

- **Registered user**: an authenticated account holder requesting voice streaming capabilities.
- **Client application**: the mobile application connecting to Telnyx WebRTC gateways.
- **Telephony provider**: Telnyx CPaaS platform accepting ephemeral WebRTC client connections.
- **System**: the backend service holding the master Telnyx API key and generating scoped ephemeral tokens.

## User Stories

- US-1: As a registered user, I want my mobile app to connect securely to live call audio streams without storing master telephony credentials on my device.
- US-2: As a registered user, I want my voice credentials to expire automatically within 1 hour, so that intercepted credentials cannot be abused indefinitely.

## Functional Requirements (EARS Acceptance Criteria)

- RF-1: WHEN an authenticated client with an active, verified account requests telephony access, THE SYSTEM shall issue an ephemeral Telnyx WebRTC token scoped exclusively to the user's assigned virtual number with a lifetime of exactly 1 hour.
- RF-2: THE SYSTEM shall never transmit the master Telnyx API key or administrative secrets to any client application or public endpoint.
- RF-3: THE SYSTEM shall store no master telephony credentials in client-held configuration, source code, local SQLite databases, or local device storage.
- RF-4: THE SYSTEM shall reject any ephemeral token request that does not include a valid, unexpired user access token.
- RF-5: IF a user account is inactive or unverified, THEN THE SYSTEM shall reject requests for ephemeral telephony credentials.
- RF-6: IF a client submits more than 10 ephemeral token requests within a rolling 5-minute window, THEN THE SYSTEM shall reject subsequent requests until the window clears.
- RF-7: IF the upstream telephony provider rejects an ephemeral credential generation request, THEN THE SYSTEM shall reject the client request with a service unavailable error and log the provider diagnostic.
- RF-8: THE SYSTEM shall record each token issuance event with the user identifier, creation timestamp, and expiration timestamp.
- RF-9: WHEN an active voice session is established with an unexpired ephemeral token, THE SYSTEM shall allow the established call leg to remain connected until normal termination even if the call duration exceeds the 1-hour token validity window.
- RF-10: THE SYSTEM shall redact all master credentials and client communication tokens from diagnostic logs, traces, and exception payloads.

## Non-Functional Requirements

- RF-11: THE SYSTEM shall transmit all token requests and responses over TLS 1.3 or higher.
- RF-12: THE SYSTEM shall enforce that ephemeral token lifetimes do not exceed 3,600 seconds (1 hour).
- RF-13: THE SYSTEM shall isolate master telephony API keys exclusively within backend environment variables (`.env`) or AWS Secrets Manager.
- RF-14: THE SYSTEM shall present all client-facing UI messages and client-directed error descriptions in Spanish, while preserving English for internal error codes, database schemas, and API telemetry.

## Edge Cases

- **Token expires during an active WebRTC call**: Because Telnyx validates the ephemeral token during initial session handshake/signaling, calls established prior to token expiration remain active until caller or callee hangs up under RF-9.
- **Client reconnects after network drop**: If the original ephemeral token has not exceeded 1 hour, the client reuses it to reconnect; if expired, the client requests a new ephemeral token under RF-1.
- **App left open past the credential lifetime**: the socket outlives the one-hour credential, so before presenting an offer the client checks the expiry and re-registers with a fresh credential when it is within five minutes of lapsing. Reusing the stale one left the backend with nothing it could dial, and the whitelisted call fell through to the mailbox.
- **Burst of token requests on incoming calls**: The rolling limit of 10 requests per 5 minutes prevents runaway loops from hammering Telnyx while providing sufficient headroom for legitimate re-connections.
- **Provider API outage**: If Telnyx token endpoint is unreachable, the system fails closed under RF-7, returning an error to the client without exposing internal stack traces.

## Out of Scope

- Call control events, audio playback, and live screening transcripts (specified in Spec 004 and Spec 008).
- Telnyx phone number purchasing, inventory provisioning, and billing.
- Revoking an already issued ephemeral token before its 1-hour natural expiration.
- Credentials for non-voice channels (SMS, messaging, carrier lookups).

## Completion Criteria

- Automated unit and integration tests verify RF-1 through RF-14.
- Authenticated client requests a token and receives an ephemeral Telnyx WebRTC credential valid for 60 minutes.
- Unauthenticated requests and requests from unverified/inactive accounts are rejected.
- Exceeding 10 requests within 5 minutes triggers rate-limiting rejection.
- Zero occurrences of the master Telnyx API key in client responses, build artifacts, or logs.

## Open Questions

- None.
