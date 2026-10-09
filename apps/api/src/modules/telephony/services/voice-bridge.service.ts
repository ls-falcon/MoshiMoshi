import { Inject, Injectable, Logger } from '@nestjs/common';

import { TelnyxCallControlService } from './telnyx-call-control.service';

/**
 * Spec 008 RF-3, RF-4, RF-5, RF-17, RF-19: linking the caller's leg to the
 * user's WebRTC leg.
 *
 * ## Why both legs are needed (corrected design)
 *
 * An earlier version of this service resolved a SIP address from configuration
 * and dialed the user's endpoint. **That was wrong**, and the correction matters
 * because it changes where the identifier comes from.
 *
 * Telnyx bridges two *existing* legs:
 *
 *   POST /v2/calls/{call_control_id}/actions/bridge
 *   { "call_control_id": "<the other leg>" }
 *
 * The path parameter identifies the leg being bridged **into**, and the body names
 * the other one. Neither leg is a SIP address to be resolved. The user's leg
 * exists only once the mobile SDK has placed a call with its login token, which
 * yields a `call_control_id` that the backend has to be told about.
 *
 * So the user's leg id is **runtime state from the device**, not configuration.
 * There is no environment variable for it, and an earlier `WEBRTC_CONNECTION_ID`
 * was invented on the assumption that one was needed. It has been removed.
 *
 * The documented SIP URI form, for the record, is `username@sip.telnyx.com` where
 * the user part is a telephony credential's `gencred...` username. That is how a
 * client *registers*; it is not how a bridge *targets* a leg.
 *
 * ## The token rule is the security rule
 *
 * The client authenticates with the short-lived ephemeral token from Spec 003.
 * The master Telnyx API key must never reach a device (AGENTS.md 2.4, RF-4), and
 * the strongest way to guarantee that is structural rather than a matter of
 * discipline: **this class has no configuration dependency at all**. It cannot
 * read a master credential even by accident, because there is no `ConfigService`
 * injected and therefore no code path that could return one. A test asserts that.
 *
 * ## Order is load-bearing
 *
 * Token, then both leg identifiers, then the carrier command. Bridging first and
 * validating second would connect a caller to a leg that then fails — a worse
 * experience, and a louder failure than refusing up front (RF-5).
 *
 * ## Token lifetime versus call lifetime
 *
 * RF-15: a call may outlive the one-hour token. Telnyx validates the token at the
 * initial handshake only, so once the bridge is established nothing here re-checks
 * it. Re-validating mid-call would hang up a perfectly healthy conversation, so
 * the absence of a re-check is deliberate.
 */

/** Validates a Spec 003 ephemeral token. */
export interface EphemeralTokenGuard {
  validate(token: string): { valid: true } | { valid: false; reason: string };
}

export type BridgeFailureReason =
  | 'invalid_token'
  | 'missing_user_leg'
  | 'same_leg'
  | 'telnyx_rejected';

export interface BridgeResult {
  bridged: boolean;
  reason?: BridgeFailureReason;
}

export const EPHEMERAL_TOKEN_GUARD = Symbol('EPHEMERAL_TOKEN_GUARD');

@Injectable()
export class VoiceBridgeService {
  private readonly logger = new Logger(VoiceBridgeService.name);

  constructor(
    private readonly callControl: TelnyxCallControlService,
    @Inject(EPHEMERAL_TOKEN_GUARD) private readonly tokenGuard: EphemeralTokenGuard,
  ) {}

  /** Nothing is buffered: this service only issues commands (RF-13). */
  get retainedBytes(): number {
    return 0;
  }

  /**
   * RF-3, RF-5: bridge the caller's leg to the user's WebRTC leg.
   *
   * @param callerLegId the inbound call's `call_control_id` (the leg to bridge into)
   * @param userLegId the WebRTC leg id reported by the device, or empty when the
   *   device has not placed a leg yet
   */
  async bridgeCallToUser(
    callerLegId: string,
    userLegId: string,
    ephemeralToken: string,
  ): Promise<BridgeResult> {
    if (!ephemeralToken || !this.tokenGuard.validate(ephemeralToken).valid) {
      this.logger.warn(
        `Rejecting bridge for ${callerLegId}: the ephemeral token is missing or invalid.`,
      );
      return { bridged: false, reason: 'invalid_token' };
    }

    // The device is the only source of its own leg id. A missing one is the
    // normal state before the user accepts, not a misconfiguration.
    if (!userLegId) {
      this.logger.warn(
        `Cannot bridge ${callerLegId}: the device has not reported a WebRTC leg yet.`,
      );
      return { bridged: false, reason: 'missing_user_leg' };
    }

    if (userLegId === callerLegId) {
      // Bridging a leg to itself would be rejected by Telnyx; catching it here
      // turns a confusing provider error into an explicit one.
      this.logger.error(
        `Refusing to bridge ${callerLegId} to itself: the device reported the caller's own leg.`,
      );
      return { bridged: false, reason: 'same_leg' };
    }

    const bridged = await this.callControl.bridgeCall(callerLegId, userLegId);
    if (!bridged) {
      return { bridged: false, reason: 'telnyx_rejected' };
    }

    // RF-15: the token is not re-checked from here on. Telnyx validates it at the
    // handshake, and a long call must not be torn down when the token lapses.
    return { bridged: true };
  }
}