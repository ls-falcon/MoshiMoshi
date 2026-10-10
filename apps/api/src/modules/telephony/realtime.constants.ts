/**
 * Path the mobile client opens its per-user channel on (Spec 008 RF-1).
 *
 * The literal now lives in `@moshimoshi/shared` because the mobile client opens
 * the same path; re-exported here so the server and its tests keep their existing
 * import (`./realtime.constants`) without pulling in the server module, which
 * would drag `ws` and Nest into a pure test.
 */
export { REALTIME_PATH } from '@moshimoshi/shared';
