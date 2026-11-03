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

// Spec 006: detection is on by default in production; the e2e suites force it off
// so the answer payload stays deterministic and no test depends on a vendor call.
process.env.TELNYX_DEEPFAKE_DETECTION = 'false';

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

// Spec 017: how long the cloud waits for the app to register after the wake-up
// push before dialling. Forced to zero so the suites do not pay the real delay.
process.env.DIRECT_RING_REGISTER_DELAY_MS = '0';

// Spec 009 RF-19: the ringback is an operator-configured asset, and the service
// deliberately plays nothing when it is unset, so the allow-path suite was
// asserting a playback that had never been requested. Every developer's
// `apps/api/.env` has a value, which is why only CI caught it. Pinned rather than
// defaulted: a local `.env` with `RINGBACK_TONE_URL=""` would otherwise reproduce
// the same silent failure.
process.env.RINGBACK_TONE_URL = 'https://media.example.test/ringback.wav';

// Spec 019 RF-5: the mailbox greeting is spoken by the assistant, so there is no
// greeting asset to configure in the e2e environment.
