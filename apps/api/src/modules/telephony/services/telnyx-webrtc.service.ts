import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * Spec 003 RF-1, RF-12: the issued credential is valid for exactly one hour and
 * must never exceed 3600 seconds.
 */
export const EPHEMERAL_TOKEN_TTL_SECONDS = 3600;

/**
 * One Spanish message for every upstream failure (Spec 003 RF-7, RF-14). The
 * provider's diagnostic is logged internally and never echoed to the client,
 * which keeps a stack trace or account detail off the wire.
 */
export const EPHEMERAL_TOKEN_UNAVAILABLE_MESSAGE =
  'El servicio de telefonía no está disponible en este momento. Inténtalo más tarde.';

/** The Telnyx credential produced upstream, before it is recorded and returned. */
export interface EphemeralTelnyxToken {
  /** The communication JWT the client uses as its WebRTC `login_token`. */
  token: string;
  /** The Telnyx credential id, the only identifier persisted (RF-8, RF-10). */
  credentialId: string;
  /** Instant the credential stops being valid. */
  expiresAt: Date;
}

/**
 * The single Telnyx boundary that holds the master API key (Spec 003 RF-2,
 * RF-13, AGENTS.md 2.4).
 *
 * The key is read from `ConfigService` at call time and only ever placed in the
 * `Authorization` header of an outbound request: it is never returned, never
 * logged, and never embedded in an exception payload (RF-10). The client
 * receives only the scoped, one-hour communication token produced by
 * `POST /v2/telephony_credentials/{id}/token`.
 */
@Injectable()
export class TelnyxWebRtcService {
  private readonly logger = new Logger(TelnyxWebRtcService.name);
  private readonly baseUrl = 'https://api.telnyx.com/v2/telephony_credentials';

  constructor(private readonly configService: ConfigService) {}

  private get apiKey(): string {
    return this.configService.get<string>('TELNYX_API_KEY') || '';
  }

  /**
   * The Telnyx Credential Connection (WebRTC/SIP) the user's virtual number is
   * attached to. `TELNYX_CONNECTION_ID` is the scope of every issued token.
   */
  private get connectionId(): string {
    return this.configService.get<string>('TELNYX_CONNECTION_ID') || '';
  }

  /**
   * Creates an on-demand credential scoped to the configured connection with a
   * one-hour expiry, then exchanges it for the communication token (RF-1, RF-12).
   *
   * A credential is created per request rather than reusing a static SIP
   * username, so an issued token can be traced to a single issuance through its
   * `credentialId`.
   *
   * @throws ServiceUnavailableException 503 when Telnyx rejects the request or is
   *   unreachable (RF-7). Nothing about the failure but the fact of it reaches
   *   the client.
   */
  async issueEphemeralToken(virtualNumber: string): Promise<EphemeralTelnyxToken> {
    const expiresAt = new Date(Date.now() + EPHEMERAL_TOKEN_TTL_SECONDS * 1000);

    try {
      const credentialResponse = await fetch(this.baseUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          connection_id: this.connectionId,
          name: `moshimoshi-${virtualNumber}`,
          expires_at: expiresAt.toISOString(),
        }),
      });

      if (!credentialResponse.ok) {
        throw await this.providerFailure(credentialResponse, 'credential creation');
      }

      const credential = (await credentialResponse.json()) as { data?: { id?: string } };
      const credentialId = credential.data?.id;

      if (!credentialId) {
        throw await this.providerFailure(credentialResponse, 'credential creation');
      }

      const tokenResponse = await fetch(`${this.baseUrl}/${credentialId}/token`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}` },
      });

      if (!tokenResponse.ok) {
        throw await this.providerFailure(tokenResponse, 'token exchange');
      }

      return {
        token: await this.readToken(tokenResponse),
        credentialId,
        expiresAt,
      };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        throw error;
      }

      // A transport failure carries the same client-facing outcome; the message
      // is logged, the master key never is (RF-10).
      this.logger.error(`Telnyx telephony credential request failed: ${(error as Error).message}`);
      throw new ServiceUnavailableException(EPHEMERAL_TOKEN_UNAVAILABLE_MESSAGE);
    }
  }

  /**
   * Reads the provider diagnostic, logs it, and returns the client-safe 503.
   * The response body is best-effort: a non-JSON error must not itself throw.
   */
  private async providerFailure(
    response: Response,
    step: string,
  ): Promise<ServiceUnavailableException> {
    const detail = await this.readProviderDetail(response);
    this.logger.error(
      `Telnyx telephony credential ${step} rejected: HTTP ${response.status}${detail ? ` - ${detail}` : ''}`,
    );
    return new ServiceUnavailableException(EPHEMERAL_TOKEN_UNAVAILABLE_MESSAGE);
  }

  private async readProviderDetail(response: Response): Promise<string> {
    try {
      const body = (await response.json()) as { errors?: Array<{ detail?: string }> };
      return body.errors?.[0]?.detail ?? '';
    } catch {
      return '';
    }
  }

  /**
   * The token endpoint answers with a bare JSON string (`"eyJ..."`). Older
   * shapes wrap it as `{ data: { token } }` or `{ token }`; both are accepted so
   * a provider response-shape change does not silently yield an empty token.
   */
  private async readToken(response: Response): Promise<string> {
    const body = (await response.json()) as unknown;

    if (typeof body === 'string') {
      return body;
    }

    if (body !== null && typeof body === 'object') {
      const record = body as { token?: unknown; data?: { token?: unknown } };
      if (typeof record.token === 'string') return record.token;
      if (typeof record.data?.token === 'string') return record.data.token;
    }

    return '';
  }
}
