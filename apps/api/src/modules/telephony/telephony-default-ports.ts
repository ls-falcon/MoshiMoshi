import { Injectable, Logger } from '@nestjs/common';

import { BuildTakeoverPushPayload } from './services/takeover-notification.service';
import type {
  TakeoverPushPayload,
  TakeoverSignal,
} from './services/takeover-notification.service';
import type { EphemeralTokenGuard } from './services/voice-bridge.service';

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
 * See `docs/specs/008-active-call-controls/tasks.md` for what remains native.
 */

/**
 * Foreground realtime channel.
 *
 * Telnyx's own call event stream is not a user-scoped socket, so this default
 * deliberately does nothing rather than broadcasting caller details to whoever
 * happens to be listening. When a per-user WebSocket server is added, this is the
 * single place to implement.
 */
@Injectable()
export class LoggingTakeoverSignalService {
  private readonly logger = new Logger(LoggingTakeoverSignalService.name);

  async emitTakeoverAvailable(signal: TakeoverSignal): Promise<void> {
    this.logger.log(
      `(no realtime transport bound) takeover available for user ${signal.userId}, ` +
        `call ${signal.callControlId}`,
    );
  }
}

/**
 * Background push channel.
 *
 * Requires `@react-native-firebase/messaging`, which is not installed. The
 * payload is still constructed and logged, so the shape stays verifiable.
 */
@Injectable()
export class LoggingTakeoverPushService {
  private readonly logger = new Logger(LoggingTakeoverPushService.name);

  async dispatchHighPriority(payload: TakeoverPushPayload): Promise<boolean> {
    this.logger.log(
      `(FCM not bound) high-priority takeover push: ${JSON.stringify(payload)}`,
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
 */
@Injectable()
export class ShapeOnlyEphemeralTokenGuard implements EphemeralTokenGuard {
  validate(token: string): { valid: true } | { valid: false; reason: string } {
    const segments = token.split('.');
    if (segments.length !== 3 || segments.some((segment) => segment.length === 0)) {
      return { valid: false, reason: 'malformed' };
    }

    try {
      const payload = JSON.parse(
        Buffer.from(segments[1], 'base64url').toString('utf8'),
      ) as { exp?: number };
      if (typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now()) {
        return { valid: false, reason: 'expired' };
      }
    } catch {
      // An opaque token with no readable claims is passed through; Telnyx
      // remains the authority on validity.
    }

    return { valid: true };
  }
}

export { BuildTakeoverPushPayload };