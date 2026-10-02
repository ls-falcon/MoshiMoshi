import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Telnyx Call Control reject causes used by the routing guard. */
export type RejectCause = 'USER_BUSY' | 'CALL_REJECTED';

/**
 * Spec 004 RF-8, RF-11: the outbound half of call control.
 *
 * Rejecting is best-effort and never throws. The caller is a webhook handler that
 * must still answer Telnyx with HTTP 200 (RF-16), and a failed reject is a
 * diagnostic, not a reason to make Telnyx retry the whole event. The master key
 * is only ever placed in the `Authorization` header (AGENTS.md 2.4).
 */
@Injectable()
export class TelnyxCallControlService {
  private readonly logger = new Logger(TelnyxCallControlService.name);
  private readonly baseUrl = 'https://api.telnyx.com/v2/calls';

  constructor(private readonly configService: ConfigService) {}

  private get apiKey(): string {
    return this.configService.get<string>('TELNYX_API_KEY') || '';
  }

  /**
   * `POST /v2/calls/{call_control_id}/actions/reject`.
   *
   * @returns true when Telnyx accepted the command, false on any failure.
   */
  async rejectCall(
    callControlId: string,
    cause: RejectCause = 'CALL_REJECTED',
  ): Promise<boolean> {
    const url = `${this.baseUrl}/${encodeURIComponent(callControlId)}/actions/reject`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ cause }),
      });

      if (!response.ok) {
        const detail = await this.readProviderDetail(response);
        this.logger.error(
          `Telnyx reject for ${callControlId} failed: HTTP ${response.status}${
            detail ? ` - ${detail}` : ''
          }`,
        );
        return false;
      }

      return true;
    } catch (error) {
      this.logger.error(
        `Telnyx reject for ${callControlId} failed: ${(error as Error).message}`,
      );
      return false;
    }
  }

  private async readProviderDetail(response: Response): Promise<string> {
    try {
      const body = (await response.json()) as { errors?: Array<{ detail?: string }> };
      return body.errors?.[0]?.detail ?? '';
    } catch {
      return '';
    }
  }
}
