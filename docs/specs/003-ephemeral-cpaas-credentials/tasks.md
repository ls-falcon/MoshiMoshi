# Tasks: Spec 003 — Ephemeral Telephony Credentials

Execution plan for issuing scoped, short-lived Telnyx WebRTC communication credentials while enforcing secret isolation, rate limiting, and session persistence.

---

### Task Dependency Graph

```
Task 1 (Prisma Token Audit Schema) ──► Task 4 (Token Generation Service) ──► Task 5 (Telephony Controller) ──► Task 7 (E2E Tests)
Task 2 (Telnyx WebRTC Client) ────────┘                                    ▲                                 ▲
Task 3 (5-Min Rate Limiter) ───────────────────────────────────────────────┘                                 │
Task 6 (Mobile WebRTC Token Handler) ────────────────────────────────────────────────────────────────────────┘
```

---

- [x] **Task 1: Create Prisma Migration for Ephemeral Telephony Token Logs**
  - **Covers**: RF-8, RF-10
  - **Scope**: In `apps/api/prisma/schema.prisma`, add `TelephonyTokenLog` model (`token_log_id` [PK], `user_id` [FK], `token_identifier`, `issued_at`, `expires_at`). Ensure no master keys or raw secret tokens are stored. Run `prisma migrate dev`.
  - **Estimated Time**: 20 min
  - **Done when**: Migration executes successfully and Prisma generates `TelephonyTokenLog` types.

- [x] **Task 2: Implement Backend Telnyx WebRTC Ephemeral Credential Service**
  - **Covers**: RF-1, RF-2, RF-7, RF-12, RF-13
  - **Scope**: Create `TelnyxWebRtcService` in `apps/api/src/modules/telephony/services/telnyx-webrtc.service.ts`. Use Telnyx REST API (`POST /v2/telephony_credentials`) to generate a scoped JWT with 3,600s (1 hour) TTL, bound to the user's Telnyx virtual number / SIP connection. Load master API key from `@nestjs/config` (`process.env.TELNYX_API_KEY`). Handle upstream API failures cleanly.
  - **Estimated Time**: 25 min
  - **Done when**: Service requests ephemeral token from Telnyx with 3600s TTL, catches upstream errors, and returns scoped communication token without logging master key.

- [x] **Task 3: Implement Rolling 5-Minute Rate Limiter for Token Requests**
  - **Covers**: RF-6
  - **Scope**: Create `TelephonyRateLimiterService` in `apps/api/src/modules/telephony/services/telephony-rate-limiter.service.ts`. Track token requests per `user_id` in a sliding 5-minute window. If requests exceed 10 within 300 seconds, reject with HTTP 429 and localized Spanish error message.
  - **Estimated Time**: 20 min
  - **Done when**: 10 token requests within 5 minutes succeed; the 11th request throws 429 Too Many Requests with Spanish error payload.

- [x] **Task 4: Implement Ephemeral Token Issuance Service with User Scoping**
  - **Covers**: RF-1, RF-4, RF-5, RF-8, RF-10
  - **Scope**: In `TelephonyService.issueEphemeralToken`, verify user is active (`is_active = true`) and verified (`is_verified = true`). Verify rate limit. Invoke `TelnyxWebRtcService` to get token. Persist record in `TelephonyTokenLog`. Redact secrets from logs. Return `{ token, expiresAt, virtualNumber }`.
  - **Estimated Time**: 25 min
  - **Done when**: Active, verified user receives 1-hour ephemeral token; unverified or inactive user receives 403 Forbidden; issuance is logged in DB.

- [x] **Task 5: Create Telephony Token REST Controller Endpoint**
  - **Covers**: RF-1, RF-4, RF-5, RF-6, RF-11, RF-14
  - **Scope**: In `apps/api/src/modules/telephony/telephony.controller.ts`, expose `POST /telephony/tokens` guarded with `JwtAuthGuard`. Validate access token and invoke `TelephonyService`. Return standard API response `{ statusCode, data, message }` over TLS 1.3.
  - **Estimated Time**: 20 min
  - **Done when**: Authenticated user request over HTTPS receives `{ statusCode: 201, data: { token, expiresAt } }`; missing JWT returns 401 Unauthorized.

- [x] **Task 6: Implement Mobile Telnyx WebRTC Client Integration & Session Persistence**
  - **Covers**: RF-1, RF-3, RF-9
  - **Scope**: In `apps/mobile/src/services/telephony/telnyx-client.ts`, configure the `@telnyx/react-native-voice-sdk` client (backed by `react-native-webrtc`, wired through the `@config-plugins/react-native-webrtc` config plugin; a typed `.d.ts` shim keeps `tsc` off the SDK's raw sources while Metro bundles the real package). Fetch ephemeral token from backend before connecting. Connect the voice client. Configure call listener so that ongoing calls persist until hangup even if the 1-hour token expires during conversation. Never store master keys in mobile code or SQLite.
  - **Estimated Time**: 30 min
  - **Done when**: Mobile client authenticates with ephemeral token, establishes WebRTC registration, and maintains active calls uninterrupted.

- [x] **Task 7: Automated Unit and Integration Test Suite for Spec 003**
  - **Covers**: RF-1 through RF-14
  - **Scope**: Create `apps/api/test/telephony/telephony-token.e2e-spec.ts` testing authenticated token issuance, 3600s TTL verification, rate limiting (10 per 5 min), rejection of unverified/inactive accounts, and zero occurrence of master secrets in responses or logs.
  - **Estimated Time**: 25 min
  - **Done when**: Test suite passes with 100% green coverage for Spec 003 requirements.
