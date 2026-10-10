import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { MEDIA_STREAM_TOKEN_ENV } from '../media-stream.constants';

/** Telnyx Call Control reject causes used by the routing guard. */
export type RejectCause = 'USER_BUSY' | 'CALL_REJECTED';

/**
 * Spec 004 RF-8, RF-11 and Spec 005 RF-1, RF-3: the outbound half of call control.
 *
 * Every command here is best-effort and never throws. The caller is a webhook
 * handler that must still answer Telnyx with HTTP 200 (RF-16), and a failed
 * command is a diagnostic, not a reason to make Telnyx retry the whole event.
 * The master key is only ever placed in the `Authorization` header
 * (AGENTS.md 2.4).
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
    return this.postAction(callControlId, 'reject', { cause });
  }

  /**
   * Spec 005 RF-1: `POST /v2/calls/{call_control_id}/actions/answer`.
   *
   * Answering is what opens the audio path the silence gate needs. It is
   * best-effort like reject, for the same reason: the caller must still
   * acknowledge the webhook with HTTP 200.
   *
   * @returns true when Telnyx accepted the command, false on any failure.
   */
  async answerCall(callControlId: string): Promise<boolean> {
    return this.postAction(callControlId, 'answer', {});
  }

  /**
   * Spec 005 RF-1: `POST /v2/calls/{call_control_id}/actions/streaming_start`.
   *
   * Telnyx connects back to `streamUrl` over WebSocket and pushes media there,
   * so the URL must be reachable from the public internet. The socket is
   * authenticated with a shared secret (`stream_auth_token`), not by the call
   * control id: the id is visible in call events, and the media URL is public.
   *
   * `stream_track` is inbound only. Media streaming is a passive fork, so it does
   * not need to carry audio towards Telnyx to keep the call alive, and requesting
   * the outbound leg would mix our own (currently silent) playback into the audio
   * the silence gate scores.
   *
   * `stream_codec: 'L16'` is required, not cosmetic: it is 16-bit linear PCM, the
   * format {@link VadProcessorService} and the robocall DSP decode. Telnyx's
   * default is PCMU (8-bit mu-law at 8 kHz), which those decoders would read as
   * noise.
   *
   * @returns true when Telnyx accepted the command, false on any failure.
   */
  async startStreaming(callControlId: string, streamUrl: string): Promise<boolean> {
    const body: Record<string, unknown> = {
      stream_url: streamUrl,
      stream_track: 'inbound_track',
      stream_codec: 'L16',
    };

    const authToken = this.configService.get<string>(MEDIA_STREAM_TOKEN_ENV);
    if (authToken) {
      body.stream_auth_token = authToken;
    }

    return this.postAction(callControlId, 'streaming_start', body);
  }

  /**
   * Spec 005 RF-3: `POST /v2/calls/{call_control_id}/actions/hangup`.
   *
   * @returns true when Telnyx accepted the command, false on any failure.
   */
  async hangupCall(callControlId: string): Promise<boolean> {
    return this.postAction(callControlId, 'hangup', {});
  }

  /**
   * Spec 008 RF-2: `POST /v2/calls/{call_control_id}/actions/playback_start`.
   *
   * Plays an asset to the caller, which is how the ringback comfort tone is
   * delivered while the user decides whether to take the call.
   */
  async startPlayback(
    callControlId: string,
    options: { audioUrl: string; loop?: number },
  ): Promise<boolean> {
    return this.postAction(callControlId, 'playback_start', {
      audio_url: options.audioUrl,
      loop: options.loop ?? 1,
    });
  }

  /** Spec 008 RF-2: `POST /v2/calls/{call_control_id}/actions/playback_stop`. */
  async stopPlayback(callControlId: string): Promise<boolean> {
    return this.postAction(callControlId, 'playback_stop', {});
  }

  /**
   * Spec 008 RF-3: `POST /v2/calls/{call_control_id}/actions/bridge`.
   *
   * Bridges two existing legs. The path parameter is the leg bridged **into**; the
   * body names the other leg. Both are `call_control_id` values — Telnyx does not
   * take a SIP address here, so `otherLegId` is the WebRTC leg id the device
   * reported, not a configured destination.
   */
  async bridgeCall(callControlId: string, otherLegId: string): Promise<boolean> {
    return this.postAction(callControlId, 'bridge', {
      call_control_id: otherLegId,
    });
  }

  /** Shared transport for the simple command actions above. */
  private async postAction(
    callControlId: string,
    action: string,
    body: Record<string, unknown>,
  ): Promise<boolean> {
    const url = `${this.baseUrl}/${encodeURIComponent(callControlId)}/actions/${action}`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const detail = await this.readProviderDetail(response);
        this.logger.error(
          `Telnyx ${action} for ${callControlId} failed: HTTP ${response.status}${
            detail ? ` - ${detail}` : ''
          }`,
        );
        return false;
      }

      return true;
    } catch (error) {
      this.logger.error(
        `Telnyx ${action} for ${callControlId} failed: ${(error as Error).message}`,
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
