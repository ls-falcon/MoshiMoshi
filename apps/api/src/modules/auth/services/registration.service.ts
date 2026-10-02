import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { ApiResponse } from '@moshimoshi/shared';

import { TooManyRequestsException } from '../../../common/exceptions/too-many-requests.exception';
import { AuthService } from './auth.service';
import { PasswordHasherService } from './password-hasher.service';
import { RegisterUserDto } from '../dto/register-user.dto';
import { ResendCodeDto } from '../dto/resend-code.dto';
import { VerifyCodeDto } from '../dto/verify-code.dto';
import { TelnyxVerifyService } from '../../telephony/services/telnyx-verify.service';
import {
  VirtualNumberService,
  NO_VIRTUAL_NUMBER_AVAILABLE_MESSAGE,
} from '../../telephony/services/virtual-number.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { UNVERIFIED_ACCOUNT_TTL_MS } from './unverified-account-cleanup.service';

/** RF-14: at most 3 dispatches per account in any rolling 60 minute window. */
const RESEND_LIMIT = 3;
const RESEND_WINDOW_MINUTES = 60;

/**
 * Identical for every registration outcome (RF-5).
 *
 * This is the single most important string in the service: the two branches it
 * covers are "new user" and "email or phone already belongs to a verified
 * account". If they differed, this endpoint would confirm which phone numbers and
 * emails are registered.
 */
const ACKNOWLEDGEMENT =
  'Si la información es válida, recibirás un código de verificación por SMS.';

/** Same reasoning as above, for the resend branch of the same enumeration check. */
const RESEND_ACKNOWLEDGEMENT = 'Si la información es válida, recibirás un código de verificación por SMS.';

const INVALID_CODE_MESSAGE = 'El código de verificación es incorrecto. Inténtalo de nuevo.';
const EXPIRED_CODE_MESSAGE =
  'El código de verificación expiró. Solicita un nuevo código para continuar.';
const ATTEMPTS_EXCEEDED_MESSAGE =
  'Se agotaron los intentos disponibles. Solicita un nuevo código para continuar.';

export interface VerifiedUserDto {
  userId: number;
  email: string;
  telnyxNumber: string;
  isVerified: true;
}

export interface PhoneVerificationResultDto {
  accessToken: string;
  refreshToken: string;
  user: VerifiedUserDto;
}

@Injectable()
export class RegistrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordHasher: PasswordHasherService,
    private readonly telnyxVerify: TelnyxVerifyService,
    private readonly authService: AuthService,
    private readonly virtualNumberService: VirtualNumberService,
  ) {}

  /**
   * RF-1, RF-5, RF-6, RF-7, RF-8, RF-17.
   *
   * A verified account is never overwritten: the request is accepted silently so
   * the caller cannot probe for registered addresses. An unverified one is
   * discarded, because the ownership of that number is still unproven and the
   * new credentials should be the only ones that can claim it.
   */
  async register(dto: RegisterUserDto): Promise<ApiResponse<{ email: string }>> {
    const existing = await this.prisma.user.findFirst({
      where: {
        OR: [
          { email: dto.email },
          { destination_personal_number: dto.telephoneNumber },
        ],
      },
    });

    if (existing?.is_verified) {
      return { statusCode: 201, data: { email: dto.email }, message: ACKNOWLEDGEMENT };
    }

    if (existing) {
      await this.prisma.user.delete({ where: { user_id: existing.user_id } });
    }

    const passwordHash = await this.passwordHasher.hashPassword(dto.password);

    // `email` and `destination_personal_number` are both unique, so a request
    // that registers the same values between the lookup above and this insert
    // fails with P2002. That outcome is the "already registered" branch by
    // definition, so it is answered exactly like the verified case (RF-5): the
    // generic acknowledgement, no dispatch, and never a 500, which would both
    // confirm the values are taken and race the SMS the other request is
    // already sending. Any other error is a genuine failure and still surfaces.
    let user;
    try {
      user = await this.prisma.user.create({
        data: {
          email: dto.email,
          destination_personal_number: dto.telephoneNumber,
          password_hash: passwordHash,
          is_verified: false,
        },
      });
    } catch (error) {
      if (this.isUniqueConstraintViolation(error)) {
        return { statusCode: 201, data: { email: dto.email }, message: ACKNOWLEDGEMENT };
      }
      throw error;
    }

    await this.dispatchAndLog(user.user_id, dto.telephoneNumber);

    return { statusCode: 201, data: { email: dto.email }, message: ACKNOWLEDGEMENT };
  }

  /**
   * RF-8, RF-14, RF-17.
   *
   * RF-14 is a rolling window rather than a fixed bucket, so the count is taken
   * against the timestamps themselves and no server-side timer state is needed.
   */
  async resendVerificationCode(dto: ResendCodeDto): Promise<ApiResponse<{ email: string }>> {
    const user = await this.prisma.user.findFirst({ where: { email: dto.email } });

    if (!user) {
      return { statusCode: 201, data: { email: dto.email }, message: RESEND_ACKNOWLEDGEMENT };
    }

    // An account that cannot or need not verify gets the same acknowledgement as
    // the unknown-email branch above: a verified account has nothing left to
    // verify, a suspended one can never sign in anyway, and an account past the
    // 24h window can never complete. In every case the SMS would reach a real
    // handset for nothing, and returning the generic reply is deliberate, since
    // a distinct one would confirm the address is registered (RF-5). Skipping
    // the dispatch before the window is counted also keeps these calls off the
    // RF-14 budget, which exists to rate-limit SMS to a user actually waiting.
    if (this.isVerificationUnavailable(user)) {
      return { statusCode: 201, data: { email: dto.email }, message: RESEND_ACKNOWLEDGEMENT };
    }

    const since = new Date(Date.now() - RESEND_WINDOW_MINUTES * 60_000);
    const recent = await this.prisma.verificationDeliveryLog.count({
      where: { user_id: user.user_id, sent_at: { gte: since } },
    });

    if (recent >= RESEND_LIMIT) {
      throw new TooManyRequestsException(
        'Solicitaste demasiados códigos. Espera unos minutos antes de intentar de nuevo.',
      );
    }

    await this.dispatchAndLog(user.user_id, user.destination_personal_number);

    return { statusCode: 201, data: { email: dto.email }, message: RESEND_ACKNOWLEDGEMENT };
  }

  /**
   * RF-9, RF-10, RF-11, RF-12, RF-13, RF-15, RF-18.
   *
   * Telnyx owns the code, its expiry, and the attempt limit (RF-9, RF-25), so
   * nothing is compared or counted locally. On success the number claim and the
   * verification flag move together in one transaction, because a verified
   * account with no number is an account that can never receive a call.
   */
  async verifyCode(dto: VerifyCodeDto): Promise<ApiResponse<PhoneVerificationResultDto>> {
    const user = await this.prisma.user.findFirst({ where: { email: dto.email } });

    if (!user) {
      throw new BadRequestException(INVALID_CODE_MESSAGE);
    }

    // Three reasons an account is not a verification target: it is suspended, it
    // already holds a number, or it is past the 24h window. All three are refused
    // with the same message as the unknown-email branch above, because this
    // endpoint is reachable with an email address alone and any distinct reply
    // would confirm that the address is registered (RF-5).
    //
    // The verified case also closes the pool-burn path: without it, a verified
    // user could resend a code, submit it, and overwrite `telnyx_number`,
    // orphaning the old number and consuming a fresh pool entry each time.
    //
    // RF-15's request-time half lives here too. The hourly cleanup job may not
    // have run yet, so the age is evaluated here as well and the answer is the
    // same either way. It runs before the outbound Telnyx call, so an expired
    // account costs no network round trip and consumes no pool number.
    if (this.isVerificationUnavailable(user)) {
      throw new BadRequestException(INVALID_CODE_MESSAGE);
    }

    const result = await this.telnyxVerify.verifyCode(
      user.destination_personal_number,
      dto.code,
    );

    if (result.outcome !== 'accepted') {
      // A refused attempt inside a live session leaves the session usable, so
      // only the terminal outcomes invalidate it (RF-13, RF-18).
      if (result.outcome === 'expired' || result.outcome === 'max_attempts_exceeded') {
        await this.prisma.verificationDeliveryLog.updateMany({
          where: { user_id: user.user_id, status: 'pending' },
          data: { status: 'invalidated' },
        });
      }

      throw new BadRequestException(this.rejectionMessage(result.outcome));
    }

    const telnyxNumber = await this.claimNumberAndVerifyUser(user.user_id);

    if (!telnyxNumber) {
      throw new BadRequestException(NO_VIRTUAL_NUMBER_AVAILABLE_MESSAGE);
    }

    await this.prisma.verificationDeliveryLog.updateMany({
      where: { user_id: user.user_id, status: 'pending' },
      data: { status: 'completed' },
    });

    const tokens = await this.authService.issueSessionTokens({
      user_id: user.user_id,
      email: user.email,
    });

    return {
      statusCode: 200,
      data: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        user: {
          userId: user.user_id,
          email: user.email,
          telnyxNumber,
          isVerified: true,
        },
      },
      message: 'Tu número de teléfono fue verificado correctamente.',
    };
  }

  /**
   * Atomically takes one unassigned number out of the pool, links it to the user,
   * and marks that user verified, so two concurrent confirmations can never share
   * a number and a verified account always has one.
   *
   * The allocation itself is owned by `VirtualNumberService` (Spec 004 RF-1,
   * RF-2); it receives this transaction handle so the pool claim, the
   * `telnyx_number` link, and `is_verified` land together or not at all. An
   * exhausted pool is reported here as `null`, which keeps Spec 001's 400
   * contract for the registration endpoint.
   */
  private async claimNumberAndVerifyUser(userId: number): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      let telnyxNumber: string;
      try {
        telnyxNumber = await this.virtualNumberService.assignVirtualNumberToUser(userId, tx);
      } catch (error) {
        if (error instanceof ServiceUnavailableException) {
          return null;
        }
        throw error;
      }

      await tx.user.update({
        where: { user_id: userId },
        data: { is_verified: true },
      });

      return telnyxNumber;
    });
  }

  /**
   * RF-15: an account still unverified 24 hours after creation is expired.
   *
   * The TTL is a property of the *unverified* state, so a verified account is
   * never expired by age, however long ago it signed up.
   */
  private isUnverifiedAccountExpired(user: {
    is_verified: boolean;
    created_at: Date;
  }): boolean {
    if (user.is_verified) {
      return false;
    }
    return user.created_at.getTime() <= Date.now() - UNVERIFIED_ACCOUNT_TTL_MS;
  }

  /**
   * Whether an account is not a valid target for verification or a resent code.
   *
   * Covers the three cases that share one treatment: suspended, already
   * verified, and past the 24h window. Callers must answer all three exactly as
   * they answer an unknown email, so this is the single place the condition is
   * spelled out and both endpoints stay consistent.
   */
  private isVerificationUnavailable(user: {
    is_active: boolean;
    is_verified: boolean;
    created_at: Date;
  }): boolean {
    return !user.is_active || user.is_verified || this.isUnverifiedAccountExpired(user);
  }

  /**
   * Prisma reports a violated unique index as error code P2002. The check is by
   * code rather than by error class so it also matches the in-memory double in
   * the tests, and it stays narrow: swallowing every create error would hide a
   * real database failure behind a success response.
   */
  private isUniqueConstraintViolation(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      (error as { code?: unknown }).code === 'P2002'
    );
  }

  /**
   * RF-17: a dispatch failure is recorded, never surfaced. The caller still gets
   * the generic acknowledgement, because telling them the SMS failed would also
   * confirm that the account exists.
   */
  private async dispatchAndLog(userId: number, phoneNumber: string): Promise<void> {
    try {
      const dispatch = await this.telnyxVerify.sendVerificationCode(phoneNumber);

      await this.prisma.verificationDeliveryLog.create({
        data: {
          user_id: userId,
          telnyx_verification_id: dispatch.verificationId,
          channel: 'SMS',
          status: 'pending',
        },
      });
    } catch {
      await this.prisma.verificationDeliveryLog.create({
        data: {
          user_id: userId,
          telnyx_verification_id: null,
          channel: 'SMS',
          status: 'failed',
        },
      });
    }
  }

  private rejectionMessage(outcome: string): string {
    if (outcome === 'expired') return EXPIRED_CODE_MESSAGE;
    if (outcome === 'max_attempts_exceeded') return ATTEMPTS_EXCEEDED_MESSAGE;
    return INVALID_CODE_MESSAGE;
  }
}
