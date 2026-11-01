import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ApiResponse } from '@moshimoshi/shared';

import { PasswordHasherService } from './password-hasher.service';
import { TokenService } from './token.service';
import { RegisterUserDto } from '../dto/register-user.dto';
import {
  VirtualNumberService,
  NO_VIRTUAL_NUMBER_AVAILABLE_MESSAGE,
} from '../../telephony/services/virtual-number.service';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  REGISTRATION_RATE_LIMITER,
  type RegistrationRateLimiterPort,
} from './registration-rate-limiter.service';

/**
 * Registration without SMS verification (decided 2026-10-05, spec amended
 * 2026-11-01).
 *
 * Telnyx Verify billed roughly $0.24 per message, and every registration cost
 * one. The account is therefore completed in a single request: provision the
 * virtual number, mark the account verified, and issue a persisted session. The
 * `verify-phone` and `resend-code` endpoints are gone, and Spec 001 now describes
 * this flow rather than the deleted one.
 *
 * ## What this costs, stated plainly
 *
 * Registration is now the **only** proof of identity, so an email or phone
 * number is no longer proven to belong to whoever supplied it. Anyone can
 * register somebody else's number and lock them out of claiming it. That is the
 * accepted trade-off for removing a per-message charge, and it is why
 * {@link RegistrationRateLimiterPort} gates the endpoint: without it, automated
 * registration would drain the Telnyx number pool, since each successful
 * registration permanently claims one.
 *
 * ## Duplicate disclosure is generic
 *
 * Email and telephone collisions both answer with the same acknowledgement and
 * no session. Returning "that address is registered" would turn this endpoint
 * into an account-enumeration oracle, which is what Spec 001 RF-5 prevents; the
 * same reasoning applies to a number, so the two cases are indistinguishable.
 *
 * `is_verified` is kept and always `true` after registration. Login, the
 * ephemeral-token gate, and telephony eligibility all still read it, so removing
 * the column would have been a much wider change for no behavioural gain.
 */

/** Identical for a new account and for any taken credential. */
const ACKNOWLEDGEMENT =
  'Si la información es válida, tu cuenta fue creada correctamente.';

/** Only ever returned on success, where the caller is already the owner. */
const SUCCESS_MESSAGE = 'Tu cuenta fue creada correctamente.';

/** Bucket used when the client IP cannot be determined. */
const UNKNOWN_IP = 'unknown';

export interface RegisteredUserDto {
  userId: number;
  email: string;
  /** Spec 011: captured at registration so the profile has them immediately. */
  firstName: string;
  lastName: string;
  telnyxNumber: string;
  isVerified: true;
}

export interface RegistrationResultDto {
  accessToken: string;
  refreshToken: string;
  user: RegisteredUserDto;
}

/**
 * Success carries the session; the duplicate-email acknowledgement carries
 * `null`, so the response shape stays typed while telling the caller nothing.
 */
export interface RegisterResponseDto {
  email: string;
}

@Injectable()
export class RegistrationService {
  private readonly logger = new Logger(RegistrationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordHasher: PasswordHasherService,
    private readonly tokenService: TokenService,
    private readonly virtualNumberService: VirtualNumberService,
    @Inject(REGISTRATION_RATE_LIMITER)
    private readonly rateLimiter: RegistrationRateLimiterPort,
  ) {}

  async register(
    dto: RegisterUserDto,
    clientIp = '',
  ): Promise<ApiResponse<RegistrationResultDto | null>> {
    // Throttle first: a rejected caller must not be able to create a row or
    // claim a pool number on the way to being told to slow down.
    this.rateLimiter.consume(clientIp.trim() || UNKNOWN_IP);

    const existing = await this.prisma.user.findFirst({
      where: {
        OR: [{ email: dto.email }, { destination_personal_number: dto.telephoneNumber }],
      },
    });

    if (existing) {
      // Email and telephone collisions answer identically (RF-5): the caller
      // learns nothing about which credential is already taken.
      return { statusCode: 201, data: null, message: ACKNOWLEDGEMENT };
    }

    const passwordHash = await this.passwordHasher.hashPassword(dto.password);

    let user;
    try {
      user = await this.prisma.user.create({
        data: {
          email: dto.email,
          // Spec 011 RF-2: already trimmed by the DTO's `@Transform`.
          first_name: dto.firstName,
          last_name: dto.lastName,
          destination_personal_number: dto.telephoneNumber,
          password_hash: passwordHash,
          // Kept for the login, token, and telephony gates. Always true from here on.
          is_verified: true,
        },
      });
    } catch (error) {
      if (this.isUniqueConstraintViolation(error)) {
        // A concurrent request claimed one of the unique columns between the
        // lookup and this insert. Which one is unknowable here, so the caller
        // gets the same acknowledgement as any other collision (RF-5).
        return { statusCode: 201, data: null, message: ACKNOWLEDGEMENT };
      }
      throw error;
    }

    const telnyxNumber = await this.claimNumber(user.user_id);
    if (!telnyxNumber) {
      // Roll the account back rather than leaving one that can never receive a
      // call. The failure is logged rather than swallowed: a rollback that does
      // not happen silently would strand both the user and a pool number.
      try {
        await this.prisma.user.delete({ where: { user_id: user.user_id } });
      } catch (rollbackError) {
        this.logger.error(
          `Failed to roll back registration for user ${user.user_id}: ${
            (rollbackError as Error).message
          }`,
        );
      }
      throw new BadRequestException(NO_VIRTUAL_NUMBER_AVAILABLE_MESSAGE);
    }

    const accessToken = this.tokenService.issueAccessToken({
      user_id: user.user_id,
      email: user.email,
    });
    // The refresh token is persisted before it is returned, so the session the
    // client stores can actually be rotated (Spec 002 RF-5). Signing one without
    // a row, as the old flow did, made the first 401 after 15 minutes fatal.
    const { token: refreshToken } = await this.tokenService.createRefreshToken(
      user.user_id,
      'registration',
    );

    return {
      statusCode: 201,
      data: {
        accessToken,
        refreshToken,
        user: {
          userId: user.user_id,
          email: user.email,
          firstName: user.first_name,
          lastName: user.last_name,
          telnyxNumber,
          isVerified: true,
        },
      },
      message: SUCCESS_MESSAGE,
    };
  }

  /**
   * Atomically takes one unassigned number out of the pool and links it to the
   * user, so two concurrent registrations can never share a number and every
   * account can receive calls.
   *
   * Allocation itself belongs to `VirtualNumberService` (Spec 004 RF-1, RF-2);
   * it receives this transaction handle so the pool claim and the user link land
   * together or not at all.
   */
  private async claimNumber(userId: number): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      try {
        return await this.virtualNumberService.assignVirtualNumberToUser(userId, tx);
      } catch (error) {
        if (error instanceof ServiceUnavailableException) {
          return null;
        }
        throw error;
      }
    });
  }

  /**
   * Prisma reports a violated unique index as P2002. Checked by code rather than
   * class so it also matches the in-memory double, and kept narrow: swallowing
   * every create error would hide a real database failure behind a 400.
   */
  private isUniqueConstraintViolation(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      (error as { code?: unknown }).code === 'P2002'
    );
  }
}
