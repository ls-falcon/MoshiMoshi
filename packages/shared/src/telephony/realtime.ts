/**
 * Spec 008 RF-1: the path of the per-user realtime channel.
 *
 * The mobile client opens a WebSocket here and the backend serves it, so the
 * literal is a cross-platform wire contract. It lives once, in `@moshimoshi/shared`
 * (AGENTS.md §2.7), instead of being written on each side where the two could
 * drift. The API re-exports it from its own `realtime.constants.ts` so its
 * existing imports keep working.
 *
 * It shares the API's HTTP port, so behind the AWS ALB this path routes to the
 * same target group as the rest of the API.
 */
export const REALTIME_PATH = '/realtime';
