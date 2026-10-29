/**
 * Deterministic environment for the e2e suite.
 *
 * Imported *before* `AppModule` so `ConfigModule.forRoot()` observes these
 * values. They are the test's own values, never real credentials: the JWT secret
 * only has to be present so `AuthService.issueSessionTokens` signs instead of
 * refusing, and the country keeps national-format normalization reproducible
 * regardless of a developer's local `.env` (RF-3).
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'e2e-test-secret';
process.env.JWT_ACCESS_TTL = process.env.JWT_ACCESS_TTL || '900s';
process.env.JWT_REFRESH_TTL = process.env.JWT_REFRESH_TTL || '604800s';
process.env.DEFAULT_COUNTRY_CODE = process.env.DEFAULT_COUNTRY_CODE || 'PE';

// Spec 015 RF-24: the master secret the per-user list keys are derived from.
// Test-only, so hash parity can be asserted without a real secret in CI.
process.env.LIST_HASH_SECRET =
  process.env.LIST_HASH_SECRET || 'e2e-personal-list-secret';

// Spec 018: the assistant-first flow is opt-in and must never depend on a
// developer's local .env, so the e2e suites force it off.
process.env.ASSISTANT_SCREENING_ENABLED = 'false';

// Spec 015/020: the same reasoning for the personal-list bypass. A developer who
// sets DISABLE_PERSONAL_LISTS=true for manual testing must not silently disable
// the list precedence these suites assert.
process.env.DISABLE_PERSONAL_LISTS = 'false';

// Spec 014: the bridge refuses to dial without a Call Control app id. CI has no
// apps/api/.env, so the e2e value must be deterministic here.
process.env.TELNYX_CALL_CONTROL_APP_ID =
  process.env.TELNYX_CALL_CONTROL_APP_ID || 'e2e-call-control-app';

// Spec 003: the Telnyx WebRTC boundary reads these. The e2e suite replaces
// `TelnyxWebRtcService` with a fake, so these are present only so the real
// service could be constructed and so the "no master key in the response"
// assertion has a concrete value to search for. They are never real keys.
process.env.TELNYX_API_KEY = process.env.TELNYX_API_KEY || 'e2e-telnyx-master-key';
process.env.TELNYX_CONNECTION_ID = process.env.TELNYX_CONNECTION_ID || 'e2e-connection-id';

// Spec 004: base64 of 32 zero bytes. Real call-control suites overwrite this
// with the public half of a generated Ed25519 pair before the app is built, so
// signatures in those tests verify; it only has to be present and well-formed.
process.env.TELNYX_PUBLIC_KEY =
  process.env.TELNYX_PUBLIC_KEY || 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

// Spec 005 RF-1: the public WebSocket URL Telnyx streams media back to. The e2e
// suite replaces the transport, but the service reads this at answer time.
process.env.MEDIA_STREAM_URL =
  process.env.MEDIA_STREAM_URL || 'wss://localhost:8080/media';

// Spec 017: how long the cloud waits for the app to register after the wake-up
// push before dialling. Forced to zero so the suites do not pay the real delay.
process.env.DIRECT_RING_REGISTER_DELAY_MS = '0';

// Spec 019 RF-5: the greeting cue the mailbox plays before recording. Forced so
// the handoff path is exercised regardless of a developer's local `.env`.
process.env.VOICEMAIL_GREETING_URL = 'https://media.example.test/voicemail-greeting.wav';

// Manual-testing switch (see `TelephonyWebhookController`). Forced off rather
// than defaulted, so a developer's local `.env` cannot silently replace the
// media/VAD pipeline the e2e suite exercises.
process.env.SCREENING_BYPASS_VAD = 'false';
