/**
 * The ephemeral telephony credential handed to a mobile client (Spec 003 RF-1).
 *
 * This is a wire contract: the backend issues it and the mobile app consumes it,
 * so it lives in `@moshimoshi/shared` and is defined exactly once (AGENTS.md 2.7).
 * It carries no master credentials by construction (RF-2, RF-3); `token` is a
 * short-lived Telnyx communication token and `expiresAt` an ISO-8601 instant.
 *
 * `sipUsername` is the per-issuance Telnyx credential's SIP identity
 * (`gencred...`, Spec 014 RF-4): the address the client itself registers with,
 * and therefore not a new secret — the holder of `token` owns that registration.
 * An empty string means the provider omitted it and the client must fail its
 * outbound leg rather than dial a destination it is not registered on.
 */
export interface EphemeralTelephonyToken {
  token: string;
  expiresAt: string;
  virtualNumber: string;
  sipUsername: string;
}
