import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { CarrierInfo, NumberLookupPort } from './identity.service';

/**
 * Spec 016 RF-1, RF-2: the carrier and line type of an incoming number.
 *
 * ## Shape of the vendor response
 *
 * Telnyx Number Lookup (`GET /v2/number_lookup/{e164}`) returns a `data` record
 * whose `carrier` object names the operator and its type. The published
 * documentation shows the endpoint and the SDK call but not the full field list,
 * so the mapper accepts the documented `carrier` fields and the portability
 * fallback, and degrades to `UNKNOWN` on anything it does not recognise. A wrong
 * guess here would only mislabel the line type; it never changes routing.
 *
 * ## Why it is bounded
 *
 * Spec 016 RF-16 gives the identity one second to reach the screen. The request is
 * capped below that so a slow vendor cannot hold the offer; a timeout is treated
 * exactly like an outage (RF-9): reputation risk, unknown operator.
 */
@Injectable()
export class TelnyxNumberLookupService implements NumberLookupPort {
  private readonly logger = new Logger(TelnyxNumberLookupService.name);
  private readonly baseUrl = 'https://api.telnyx.com/v2/number_lookup';

  constructor(private readonly configService: ConfigService) {}

  async lookup(e164: string): Promise<CarrierInfo | null> {
    const apiKey = this.configService.get<string>('TELNYX_API_KEY') || '';
    if (!apiKey) {
      return null;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);

    try {
      const response = await fetch(
        `${this.baseUrl}/${encodeURIComponent(e164)}?type=carrier`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: controller.signal,
        },
      );

      if (!response.ok) {
        this.logger.warn(`Number lookup for ${e164} answered ${response.status}.`);
        return null;
      }

      const body = (await response.json()) as { data?: Record<string, unknown> };
      return mapLookupRecord(body.data ?? {});
    } catch (error) {
      // AbortError is the timeout; anything else is a transport failure. Both
      // mean "no carrier data", never "no call".
      this.logger.warn(`Number lookup for ${e164} failed: ${(error as Error).message}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Below the one-second display budget (Spec 016 RF-16). */
export const LOOKUP_TIMEOUT_MS = 800;

/** Maps the vendor's carrier type vocabulary onto the shared line types. */
export function mapLineType(value: unknown): CarrierInfo['lineType'] {
  if (typeof value !== 'string') {
    return 'UNKNOWN';
  }

  const normalised = value.toLowerCase().replace(/[\s_-]/g, '');
  if (normalised === 'mobile' || normalised === 'wireless' || normalised === 'cell') {
    return 'MOBILE';
  }
  if (normalised === 'landline' || normalised === 'fixed' || normalised === 'fixedline') {
    return 'FIXED';
  }
  if (normalised === 'voip' || normalised === 'nonfixed' || normalised === 'nonfixedvoip') {
    return 'VOIP';
  }
  return 'UNKNOWN';
}

/**
 * Projects a lookup record onto the two fields the app shows.
 *
 * `carrier.name` and `carrier.type` are the documented carrier lookup fields;
 * the portability block is the fallback when the vendor only reports that shape.
 */
export function mapLookupRecord(data: Record<string, unknown>): CarrierInfo {
  const carrier = (data.carrier ?? {}) as Record<string, unknown>;
  const portability = (data.portability ?? {}) as Record<string, unknown>;

  const name = carrier.name;
  const type = carrier.type ?? portability.line_type ?? data.line_type;

  return {
    carrier: typeof name === 'string' && name.trim().length > 0 ? name.trim() : null,
    lineType: mapLineType(type),
  };
}
