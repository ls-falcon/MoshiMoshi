import { Inject, Injectable, Logger } from '@nestjs/common';

import { TelnyxCallControlService } from './telnyx-call-control.service';

/**
 * Spec 008 RF-3, RF-4, RF-5, RF-17, RF-19: linking the caller leg to the
 * user's WebRTC leg.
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
 * ## Why the token is checked before anything else
 *
 * An expired or invalid token must fail closed, and it must fail *before* a
 * carrier-side command is issued. Bridging first and validating second would
 * connect a caller to a leg that then fails, which is both a worse user
 * experience and a louder failure than refusing up front (RF-5).
 *
 * ## Token lifetime versus call lifetime
 *
 * RF-15: a call may outlive the one-hour token. Telnyx validates the token at the
 * initial handshake only, so once the bridge is established nothing here re-checks
 * it. Re-validating mid-call would hang up a perfectly healthy conversation, so
 * the absence of a re-check is deliberate.
 */

/** Resolves the user's WebRTC SIP address on the Telnyx connection. */
export interface VoiceSipAddressPort {
  resolveSipAddress(userId: number): Promise<string>;
}

/** Validates a Spec 003 ephemeral token. */
export interface EphemeralTokenGuard {
  validate(token: string): { valid: true } | { valid: false; reason: string };
}

export type BridgeFailureReason = 'invalid_token' | 'no_sip_address' | 'telnyx_rejected';

export interface BridgeResult {
  bridged: boolean;
  reason?: BridgeFailureReason;
}

export const VOICE_SIP_ADDRESS_PORT = Symbol('VOICE_SIP_ADDRESS_PORT');
export const EPHEMERAL_TOKEN_GUARD = Symbol('EPHEMERAL_TOKEN_GUARD');

@Injectable()
export class VoiceBridgeService {
  private readonly logger = new Logger(VoiceBridgeService.name);

  constructor(
    private readonly callControl: TelnyxCallControlService,
    @Inject(VOICE_SIP_ADDRESS_PORT) private readonly sipAddressPort: VoiceSipAddressPort,
    @Inject(EPHEMERAL_TOKEN_GUARD) private readonly tokenGuard: EphemeralTokenGuard,
  ) {}

  /** Nothing is buffered: this service only issues commands (RF-13). */
  get retainedBytes(): number {
    return 0;
  }

  /**
   * RF-3, RF-5: bridge the caller to the user, or explain why not.
   *
   * Order is load-bearing: token, then address, then the carrier command.
   */
  async bridgeCallToUser(
    callControlId: string,
    userId: number,
    ephemeralToken: string,
  ): Promise<BridgeResult> {
    if (!ephemeralToken || !this.tokenGuard.validate(ephemeralToken).valid) {
      this.logger.warn(
        `Rejecting bridge for ${callControlId}: the ephemeral token is missing or invalid.`,
      );
      return { bridged: false, reason: 'invalid_token' };
    }

    const sipAddress = await this.sipAddressPort.resolveSipAddress(userId);
    if (!sipAddress) {
      this.logger.error(
        `Cannot bridge ${callControlId}: no WebRTC SIP address is configured for the connection.`,
      );
      return { bridged: false, reason: 'no_sip_address' };
    }

    const bridged = await this.callControl.bridgeCall(callControlId, sipAddress);
    if (!bridged) {
      return { bridged: false, reason: 'telnyx_rejected' };
    }

    // RF-15: the token is not re-checked from here on. Telnyx validates it at the
    // handshake, and a long call must not be torn down when the token lapses.
    return { bridged: true };
  }
}