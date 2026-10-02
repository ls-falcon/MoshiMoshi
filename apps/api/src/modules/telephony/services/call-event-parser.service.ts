import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { normalizePhoneNumber } from '@moshimoshi/shared';

/**
 * Spec 004 RF-4: a concealed or unnormalizable caller id is recorded under this
 * literal, not as an empty string, so the filter pipeline and the UI can treat
 * "anonymous" as a real, matchable value.
 */
export const ANONYMOUS_ORIGIN = 'ANONYMOUS';

/** Call Control events Spec 004 handles; anything else is acknowledged but ignored. */
export const SUPPORTED_CALL_EVENTS = [
  'call.initiated',
  'call.answered',
  'call.hangup',
] as const;

export type SupportedCallEvent = (typeof SUPPORTED_CALL_EVENTS)[number];

/**
 * Tokens Telnyx (and carriers) use to report an unavailable caller id. Compared
 * case-insensitively.
 */
const ANONYMOUS_TOKENS = new Set([
  'anonymous',
  'unknown',
  'private',
  'restricted',
  'withheld',
  'unavailable',
]);

/** What the ingestion service and the routing guard need from a webhook. */
export interface ParsedCallEvent {
  eventType: string;
  /** True only for a supported event that also carries a call control id. */
  supported: boolean;
  callControlId: string | null;
  /** Strict E.164, or {@link ANONYMOUS_ORIGIN} (RF-4). */
  originNumber: string;
  /** Strict E.164, or `''` when the destination is absent/unnormalizable. */
  destinationNumber: string;
  startedAt: Date;
}

interface TelnyxCallControlEnvelope {
  data?: {
    event_type?: unknown;
    occurred_at?: unknown;
    payload?: {
      call_control_id?: unknown;
      from?: unknown;
      to?: unknown;
      start_time?: unknown;
    };
  };
}

/**
 * Spec 004 RF-3, RF-4. Turns a raw Telnyx Call Control envelope into the small,
 * typed shape the rest of the pipeline consumes, and normalizes numbers to
 * strict E.164 using the one shared implementation (Constitution §7).
 *
 * Parsing is deliberately total: a malformed or unsupported event never throws,
 * it comes back with `supported: false`. That is what lets the webhook
 * controller acknowledge every delivery with HTTP 200 (RF-16) instead of
 * inviting Telnyx to retry a payload we could never process.
 */
@Injectable()
export class CallEventParserService {
  constructor(private readonly configService: ConfigService) {}

  parse(webhook: unknown): ParsedCallEvent {
    const envelope = (webhook ?? {}) as TelnyxCallControlEnvelope;
    const data = envelope.data ?? {};
    const payload = data.payload ?? {};

    const eventType = typeof data.event_type === 'string' ? data.event_type : '';
    const callControlId =
      typeof payload.call_control_id === 'string' && payload.call_control_id.length > 0
        ? payload.call_control_id
        : null;

    const supported =
      callControlId !== null &&
      (SUPPORTED_CALL_EVENTS as readonly string[]).includes(eventType);

    return {
      eventType,
      supported,
      callControlId,
      originNumber: this.normalizeOrigin(payload.from),
      destinationNumber: this.normalizeDestination(payload.to),
      startedAt: this.parseTimestamp(
        payload.start_time ?? data.occurred_at,
      ),
    };
  }

  /**
   * RF-4. A missing, blank, or anonymous token becomes {@link ANONYMOUS_ORIGIN};
   * anything else is normalized, and a value that still cannot be normalized is
   * treated as anonymous rather than persisted raw.
   */
  private normalizeOrigin(raw: unknown): string {
    if (raw === undefined || raw === null) {
      return ANONYMOUS_ORIGIN;
    }

    const value = String(raw).trim();
    if (value === '' || ANONYMOUS_TOKENS.has(value.toLowerCase())) {
      return ANONYMOUS_ORIGIN;
    }

    try {
      return normalizePhoneNumber(value, this.countryHint());
    } catch {
      return ANONYMOUS_ORIGIN;
    }
  }

  private normalizeDestination(raw: unknown): string {
    if (raw === undefined || raw === null) {
      return '';
    }

    const value = String(raw).trim();
    if (value === '') {
      return '';
    }

    try {
      return normalizePhoneNumber(value, this.countryHint());
    } catch {
      return '';
    }
  }

  private parseTimestamp(raw: unknown): Date {
    if (typeof raw === 'string') {
      const parsed = new Date(raw);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed;
      }
    }
    return new Date();
  }

  private countryHint(): string | undefined {
    return this.configService.get<string>('DEFAULT_COUNTRY_CODE') || undefined;
  }
}
