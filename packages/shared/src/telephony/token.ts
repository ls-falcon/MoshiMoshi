/**
 * The ephemeral telephony credential handed to a mobile client (Spec 003 RF-1).
 *
 * This is a wire contract: the backend issues it and the mobile app consumes it,
 * so it lives in `@moshimoshi/shared` and is defined exactly once (AGENTS.md 2.7).
 * It carries no master credentials by construction (RF-2, RF-3); `token` is a
 * short-lived Telnyx communication token and `expiresAt` an ISO-8601 instant.
 */
export interface EphemeralTelephonyToken {
  token: string;
  expiresAt: string;
  virtualNumber: string;
}
