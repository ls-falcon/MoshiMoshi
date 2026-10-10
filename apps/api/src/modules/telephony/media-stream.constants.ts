/**
 * Shared constants for the Telnyx media WebSocket (Spec 005 RF-1).
 *
 * Kept in their own module so both the outbound side
 * (`TelnyxCallControlService.startStreaming`) and the inbound server
 * (`MediaStreamServer`) depend on the same values without importing each other.
 * `call-streaming.service.ts` imports `TelnyxCallControlService`, so a constant
 * defined there would close a cycle the moment the transport needed it too.
 */

/**
 * URL path the media server listens on.
 *
 * The server shares the API HTTP port by claiming this path on the `upgrade`
 * event (it is a plain provider, not a Nest `@WebSocketGateway`, so no `WsAdapter`
 * is involved), so `MEDIA_STREAM_URL` must end in this path, e.g.
 * `wss://api.example.com/media`. Behind the AWS ALB the same path is routed to
 * the API target group.
 */
export const MEDIA_STREAM_PATH = '/media';

/**
 * Environment variable holding the shared secret echoed by Telnyx on the media
 * socket. Sent as `stream_auth_token` and returned in the
 * `x-telnyx-streaming-auth-token` upgrade header. When unset the socket accepts
 * unauthenticated connections and logs a warning.
 */
export const MEDIA_STREAM_TOKEN_ENV = 'MEDIA_STREAM_TOKEN';
