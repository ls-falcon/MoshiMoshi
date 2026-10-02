import { Injectable, InternalServerErrorException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface TelnyxSendVerificationResult {
  verificationId: string;
  status: string;
}

/**
 * Outcome of a submitted code, as reported by Telnyx.
 *
 * `expired` and `max_attempts_exceeded` are distinct from a plain `rejected`
 * because the caller must react differently (RF-12 versus RF-13): an expired
 * session needs a new dispatch, and so does an exhausted attempt limit.
 *
 * Under RF-9 the 10-minute validity window and the attempt limit are properties
 * of the Telnyx Verify profile, so these are the only place they are observable.
 * The server must never derive them itself (RF-25).
 */
export type TelnyxVerifyOutcome = 'accepted' | 'rejected' | 'expired' | 'max_attempts_exceeded';

/** Response codes documented by the Telnyx Verify quickstart reference. */
const MAX_ATTEMPTS_EXCEEDED = 'max_attempts_exceeded';
const EXPIRED = 'expired';
const ACCEPTED = 'accepted';

/**
 * Maps a raw Telnyx `response_code` onto {@link TelnyxVerifyOutcome}.
 *
 * Anything unrecognised is treated as a plain rejection: an unknown code must not
 * be able to promote an account to verified, which is the only irreversible
 * outcome of this call.
 */
function toOutcome(responseCode: string | undefined): TelnyxVerifyOutcome {
  if (responseCode === ACCEPTED) return 'accepted';
  if (responseCode === EXPIRED) return 'expired';
  if (responseCode === MAX_ATTEMPTS_EXCEEDED) return 'max_attempts_exceeded';
  return 'rejected';
}

export interface TelnyxVerifyCodeResult {
  status: 'accepted' | 'rejected';
  outcome: TelnyxVerifyOutcome;
  responseCode?: string;
}

@Injectable()
export class TelnyxVerifyService {
  private readonly baseUrl = 'https://api.telnyx.com/v2/verifications';

  constructor(private readonly configService: ConfigService) {}

  private get apiKey(): string {
    return this.configService.get<string>('TELNYX_API_KEY') || '';
  }

  private get verifyProfileId(): string {
    return this.configService.get<string>('TELNYX_VERIFY_PROFILE_ID') || '';
  }

  /**
   * Triggers an SMS verification code dispatch to a telephone number via Telnyx Verify API.
   * Endpoint: POST /v2/verifications/by_phone_number/sms
   */
  async sendVerificationCode(phoneNumber: string): Promise<TelnyxSendVerificationResult> {
    const url = `${this.baseUrl}/by_phone_number/sms`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          phone_number: phoneNumber,
          verify_profile_id: this.verifyProfileId,
        }),
      });

      if (!response.ok) {
        const errorData = (await response.json().catch(() => ({}))) as { errors?: Array<{ detail?: string }> };
        const message = errorData.errors?.[0]?.detail || `Telnyx Verify API returned HTTP ${response.status}`;
        throw new InternalServerErrorException(`Telnyx Verify API failure: ${message}`);
      }

      const payload = (await response.json()) as { data: { id: string; status: string } };

      return {
        verificationId: payload.data.id,
        status: payload.data.status,
      };
    } catch (error) {
      if (error instanceof InternalServerErrorException || error instanceof BadRequestException) {
        throw error;
      }
      throw new InternalServerErrorException(`Error connecting to Telnyx Verify API: ${(error as Error).message}`);
    }
  }

  /**
   * Verifies a 6-digit verification code submitted by the user via Telnyx Verify API action endpoint.
   * Endpoint: POST /v2/verifications/by_phone_number/actions/verify
   */
  async verifyCode(phoneNumber: string, code: string): Promise<TelnyxVerifyCodeResult> {
    const url = `${this.baseUrl}/by_phone_number/actions/verify`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          phone_number: phoneNumber,
          code,
        }),
      });

      if (!response.ok) {
        const errorData = (await response.json().catch(() => ({}))) as { errors?: Array<{ detail?: string }> };
        const message = errorData.errors?.[0]?.detail || `Telnyx Verify API returned HTTP ${response.status}`;
        
        // A 400/422 means Telnyx processed the request and refused the code, which
        // is an expected branch (RF-12), not a transport failure.
        if (response.status === 400 || response.status === 422) {
          return { status: 'rejected', outcome: 'rejected', responseCode: message };
        }
        
        throw new InternalServerErrorException(`Telnyx Verify API failure: ${message}`);
      }

      const payload = (await response.json()) as { data: { status: string; response_code?: string } };

      const responseCode = payload.data.response_code || payload.data.status;
      const outcome = toOutcome(responseCode);

      return {
        status: outcome === 'accepted' ? 'accepted' : 'rejected',
        outcome,
        responseCode,
      };
    } catch (error) {
      if (error instanceof InternalServerErrorException || error instanceof BadRequestException) {
        throw error;
      }
      throw new InternalServerErrorException(`Error verifying code via Telnyx Verify API: ${(error as Error).message}`);
    }
  }
}
