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
  process.env.MEDIA_STREAM_URL || 'wss://localhost:8080/telephony/media';
