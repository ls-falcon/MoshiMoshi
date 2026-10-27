import { Injectable, Logger } from '@nestjs/common';

import { BuildTakeoverPushPayload } from './services/takeover-notification.service';
import type { TakeoverPushPayload } from './services/takeover-notification.service';

/**
 * Default ports for the Spec 008 integrations whose native and network
 * transports are not wired in this repository.
 *
 * Each default is deliberately inert but **faithful**: it accepts the same
 * arguments and returns the same shapes as the real adapter would, so the code
 * above it is final and swapping in the real implementation is a provider change
 * rather than a rewrite. Each logs at the level that makes the absence visible
 * without pretending to have done the work.
 *
 * The foreground realtime channel is the exception: it is implemented in
 * `RealtimeServer` and bound to `TakeoverSignalPort` directly, so no inert
 * default remains for it. See `docs/specs/008-active-call-controls/tasks.md`
 * for what remains native.
 */

/**
 * Background push channel.
 *
 * The no-credentials fallback: when no Firebase service account is configured,
 * `TelephonyModule` binds `TAKEOVER_PUSH_PORT` to this instead of the real
 * `FcmTakeoverPushService`. The payload is still constructed and logged, so the
 * shape stays verifiable and an offer is reported undeliverable (RF-9, RF-16),
 * which is the honest outcome when there is nowhere to send it.
 */
@Injectable()
export class LoggingTakeoverPushService {
  private readonly logger = new Logger(LoggingTakeoverPushService.name);

  async dispatchHighPriority(userId: number, payload: TakeoverPushPayload): Promise<boolean> {
    this.logger.log(
      `(FCM not bound) high-priority takeover push for user ${userId}: ${JSON.stringify(payload)}`,
    );
    return false;
  }
}

/**
 * Minimal validation of a Spec 003 ephemeral token.
 *
 * A JWT is three dot-separated segments; this checks the shape and, when the
 * token carries a readable `exp`, that it has not lapsed. It deliberately does
 * **not** verify the signature: that is Telnyx's job at the WebRTC handshake, and
 * duplicating verification here would require shipping the signing material to
 * this process, which is exactly what RF-4 forbids.
 *
 * Retired with the Spec 014 backend-dialled device leg: the Answer action no
 * longer carries a client token for the backend to pre-validate. Kept out of the
 * module because the realtime path already verifies its own credentials.
 */

export { BuildTakeoverPushPayload };