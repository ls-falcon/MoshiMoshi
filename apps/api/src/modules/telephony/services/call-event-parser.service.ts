import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CONCEALED_CALLER_ID, normalizePhoneNumber } from '@moshimoshi/shared';

/**
 * Spec 004 RF-4: a concealed or unnormalizable caller id is recorded under this
 * literal, not as an empty string, so the filter pipeline and the UI can treat
 * "anonymous" as a real, matchable value.
 *
 * The literal itself lives in the shared contract, because the mobile client
 * compares against it too (Spec 023 RF-13 hides the rating for a concealed
 * caller); this name is kept for the many call sites that already use it.
 */
export const ANONYMOUS_ORIGIN = CONCEALED_CALLER_ID;

/** Call Control events Spec 004 handles; anything else is acknowledged but ignored. */
export const SUPPORTED_CALL_EVENTS = [
  'call.initiated',
  'call.answered',
  'call.hangup',
  // Spec 018: the assistant's prompt finished playing, and a transcription
  // fragment is available.
  'call.speak.ended',
  'call.transcription',
  'call.recording.saved',
  // Spec 006: the carrier's synthetic-voice verdict, or its failure.
  'call.deepfake_detection.result',
  'call.deepfake_detection.error',
] as const;

export type SupportedCallEvent = (typeof SUPPORTED_CALL_EVENTS)[number];

/** Spec 019: the provider recording saved event. */
export interface ParsedRecording {
  recordingId: string | null;
  recordingUrl: string | null;
  durationSeconds: number;
}

/** Spec 018: one transcription fragment delivered by Telnyx. */
export interface ParsedTranscription {
  text: string;
  confidence: number;
  isFinal: boolean;
}

/**
 * Spec 006: the carrier's deepfake verdict, or the reason one never arrived.
 *
 * One verdict per answered call. `result` is null for the error event, which is
 * reported as a diagnostic and never as evidence.
 */
export interface ParsedDeepfake {
  result: 'real' | 'fake' | 'silence_timeout' | null;
  score: number | null;
  consistency: number | null;
  errorMessage: string | null;
}

/**
 * Telnyx `payload.direction`, normalized. `unknown` covers a missing or
 * unexpected value so a payload without the field behaves exactly as before
 * (fails open toward ingestion); only an explicit `outgoing` is ever dropped.
 */
export type CallEventDirection = 'incoming' | 'outgoing' | 'unknown';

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
  /** Telnyx `data.id`: stable across a retried delivery, different per event. */
  eventId?: string;
  /** True only for a supported event that also carries a call control id. */
  supported: boolean;
  callControlId: string | null;
  /** Strict E.164, or {@link ANONYMOUS_ORIGIN} (RF-4). */
  originNumber: string;
  /** Strict E.164, or `''` when the destination is absent/unnormalizable. */
  destinationNumber: string;
  /** Telnyx leg direction (Spec 014: the device's own leg is `outgoing`). */
  direction: CallEventDirection;
  startedAt: Date;
  /** Spec 018: present only for `call.transcription`. */
  transcription?: ParsedTranscription;
  /** Spec 019: present only for `call.recording.saved`. */
  recording?: ParsedRecording;
  /** Spec 006: present only for the two deepfake webhooks. */
  deepfake?: ParsedDeepfake;
  /**
   * Spec 021 (diagnostic): the `client_state` the carrier echoed back for the
   * command that produced this event, decoded. Absent when the event carried
   * none; `null` when it carried something that is not base64 JSON.
   */
  clientState?: Record<string, unknown> | null;
  /** Spec 021 (diagnostic): `payload.status`, as reported on `call.speak.ended`. */
  speakStatus?: string | null;
}

interface TelnyxCallControlEnvelope {
  data?: {
    event_type?: unknown;
    /** Event identity: a retried delivery repeats it, a new event does not. */
    id?: unknown;
    occurred_at?: unknown;
    payload?: {
      call_control_id?: unknown;
      from?: unknown;
      to?: unknown;
      start_time?: unknown;
      direction?: unknown;
      transcription_data?: {
        transcript?: unknown;
        confidence?: unknown;
        is_final?: unknown;
      };
      recording_id?: unknown;
      recording_urls?: unknown;
      public_recording_urls?: unknown;
      duration_millis?: unknown;
      /// Spec 006: `call.deepfake_detection.result` / `.error`.
      result?: unknown;
      score?: unknown;
      consistency?: unknown;
      error_message?: unknown;
      /// Spec 021 (diagnostic): echoed by the carrier on the command's events.
      client_state?: unknown;
      status?: unknown;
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

    const parsed: ParsedCallEvent = {
      eventType,
      supported,
      callControlId,      originNumber: this.normalizeOrigin(payload.from),
      destinationNumber: this.normalizeDestination(payload.to),
      direction: this.parseDirection(payload.direction),
      startedAt: this.parseTimestamp(
        payload.start_time ?? data.occurred_at,
      ),
      transcription: this.parseTranscription(payload.transcription_data),
      recording: this.parseRecording(
        payload.recording_id,
        payload.recording_urls,
        payload.public_recording_urls,
        payload.duration_millis,
      ),
      deepfake: this.parseDeepfake(
        payload.result,
        payload.score,
        payload.consistency,
        payload.error_message,
      ),
    };

    // Only set when the event actually carried them, so the shape of an event
    // without them is unchanged.
    if (typeof data.id === 'string' && data.id.length > 0) {
      parsed.eventId = data.id;
    }
    const clientState = this.parseClientState(payload.client_state);
    if (clientState !== undefined) {
      parsed.clientState = clientState;
    }
    if (typeof payload.status === 'string') {
      parsed.speakStatus = payload.status;
    }

    return parsed;
  }

  /**
   * Spec 021 (diagnostic): decodes the `client_state` a command was sent with.
   *
   * Telnyx echoes it on the command's webhooks, which is the only field that can
   * tell an interrupted utterance apart from the one that replaced it. The value
   * is opaque to the parser: anything that is not base64 JSON comes back as
   * `null` (present but unusable) rather than throwing, and a missing field as
   * `undefined` (nothing to report).
   */
  private parseClientState(
    raw: unknown,
  ): Record<string, unknown> | null | undefined {
    if (typeof raw !== 'string' || raw.length === 0) {
      return undefined;
    }
    try {
      const decoded: unknown = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
      if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) {
        return null;
      }
      return decoded as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  /**
   * Spec 006: reads the carrier verdict.
   *
   * The event is total like the rest of the parser: an unknown `result` becomes
   * null rather than throwing, and a missing score stays null, which is exactly how
   * `silence_timeout` is reported.
   */
  private parseDeepfake(
    rawResult: unknown,
    rawScore: unknown,
    rawConsistency: unknown,
    rawError: unknown,
  ): ParsedDeepfake | undefined {
    if (rawResult === undefined && rawError === undefined) {
      return undefined;
    }

    const result =
      rawResult === 'real' || rawResult === 'fake' || rawResult === 'silence_timeout'
        ? rawResult
        : null;

    return {
      result,
      score: typeof rawScore === 'number' ? rawScore : null,
      consistency: typeof rawConsistency === 'number' ? rawConsistency : null,
      errorMessage: typeof rawError === 'string' ? rawError : null,
    };
  }

  private parseRecording(
    rawId: unknown,
    rawUrls: unknown,
    rawPublicUrls: unknown,
    rawDuration: unknown,
  ): ParsedRecording | undefined {
    if (rawId === undefined && rawUrls === undefined && rawPublicUrls === undefined) {
      return undefined;
    }
    // `public_recording_urls` is the HTTP copy; `recording_urls` can point at a
    // private bucket (`s3://`, `gs://`) that the device cannot fetch.
    const recordingUrl =
      this.pickRecordingUrl(rawPublicUrls) ?? this.pickRecordingUrl(rawUrls);
    const durationSeconds =
      typeof rawDuration === 'number' && rawDuration > 0
        ? Math.round(rawDuration / 1000)
        : 0;
    return {
      recordingId: typeof rawId === 'string' ? rawId : null,
      recordingUrl,
      durationSeconds,
    };
  }

  private pickRecordingUrl(raw: unknown): string | null {
    if (typeof raw === 'string') {
      return raw.startsWith('http://') || raw.startsWith('https://') ? raw : null;
    }
    if (raw && typeof raw === 'object') {
      const urls = raw as Record<string, unknown>;
      const candidates = [urls.mp3, urls.wav, ...Object.values(urls)];
      for (const candidate of candidates) {
        if (
          typeof candidate === 'string' &&
          (candidate.startsWith('http://') || candidate.startsWith('https://'))
        ) {
          return candidate;
        }
      }
    }
    return null;
  }

  private parseTranscription(
    raw: { transcript?: unknown; confidence?: unknown; is_final?: unknown } | undefined,
  ): ParsedTranscription | undefined {
    if (!raw || typeof raw.transcript !== 'string') {
      return undefined;
    }
    return {
      text: raw.transcript,
      confidence: typeof raw.confidence === 'number' ? raw.confidence : 0,
      isFinal: raw.is_final === true,
    };
  }

  private parseDirection(raw: unknown): CallEventDirection {
    if (raw === 'incoming') {
      return 'incoming';
    }
    if (raw === 'outgoing') {
      return 'outgoing';
    }
    return 'unknown';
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
