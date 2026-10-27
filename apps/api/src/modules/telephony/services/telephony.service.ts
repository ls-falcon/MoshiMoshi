import { ForbiddenException, Injectable } from '@nestjs/common';
import type { ApiResponse, EphemeralTelephonyToken } from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';
import { TelephonyRateLimiterService } from './telephony-rate-limiter.service';
import { TelnyxWebRtcService } from './telnyx-webrtc.service';

/** Client-facing success message (Spec 003 RF-14). */
export const TELEPHONY_TOKEN_SUCCESS_MESSAGE =
  'Token de telefonía emitido correctamente.';

/**
 * One message for every ineligible account (Spec 003 RF-5). Whether the account
 * is unknown, deactivated, or unverified is deliberately not distinguished: the
 * caller is already authenticated, so the only actionable reply is that the
 * account is not currently eligible.
 */
export const ACCOUNT_NOT_ELIGIBLE_MESSAGE =
  'La cuenta debe estar activa y verificada para solicitar credenciales de telefonía.';

/** A verified account with no assigned virtual number cannot be scoped (RF-1). */
export const NO_VIRTUAL_NUMBER_MESSAGE =
  'La cuenta no tiene un número virtual asignado.';

/**
 * Orchestrates ephemeral credential issuance (Spec 003 RF-1, RF-4, RF-5, RF-6,
 * RF-8).
 *
 * The access token is verified by `JwtAuthGuard` before this service runs
 * (RF-4), but the account state is re-read here on purpose: access tokens are
 * stateless and live for 15 minutes, so an account deactivated in the meantime
 * must not be able to obtain voice credentials (RF-5). Only after the account is
 * eligible is a rate-limit slot consumed (RF-6), and only after Telnyx succeeds
 * is the issuance recorded (RF-8).
 */
@Injectable()
export class TelephonyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly telnyxWebRtc: TelnyxWebRtcService,
    private readonly rateLimiter: TelephonyRateLimiterService,
  ) {}

  /**
   * Issues a one-hour Telnyx communication token scoped to the user's assigned
   * virtual number.
   *
   * @throws ForbiddenException 403 when the account is unknown, unverified,
   *   deactivated, or has no virtual number.
   * @throws TooManyRequestsException 429 when the rolling request limit is hit.
   * @throws ServiceUnavailableException 503 when Telnyx rejects the request.
   */
  async issueEphemeralToken(userId: number): Promise<ApiResponse<EphemeralTelephonyToken>> {
    const user = await this.prisma.user.findFirst({ where: { user_id: userId } });

    if (!user || !user.is_active || !user.is_verified) {
      throw new ForbiddenException(ACCOUNT_NOT_ELIGIBLE_MESSAGE);
    }

    if (!user.telnyx_number) {
      throw new ForbiddenException(NO_VIRTUAL_NUMBER_MESSAGE);
    }

    this.rateLimiter.consume(userId);

    const issued = await this.telnyxWebRtc.issueEphemeralToken(user.telnyx_number);

    // RF-8: the audit row stores the Telnyx credential id and the validity
    // window, never the communication token itself (RF-10).
    await this.prisma.telephonyTokenLog.create({
      data: {
        user_id: userId,
        token_identifier: issued.credentialId,
        issued_at: new Date(),
        expires_at: issued.expiresAt,
      },
    });

    return {
      statusCode: 201,
      data: {
        token: issued.token,
        expiresAt: issued.expiresAt.toISOString(),
        virtualNumber: user.telnyx_number,
        // The client dials its own credential's SIP identity to place its
        // bridgeable leg (Spec 014 RF-4). It is the address the issued token
        // registers with, so it is not a master credential (RF-2, RF-3).
        sipUsername: issued.sipUsername ?? '',
      },
      message: TELEPHONY_TOKEN_SUCCESS_MESSAGE,
    };
  }
}
