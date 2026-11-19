import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Telnyx Call Control reject causes used by the routing guard. */
export type RejectCause = 'USER_BUSY' | 'CALL_REJECTED';

/**
 * Spec 006 RF-2, Spec 005 RF-11: how the carrier's deepfake classifier is
 * requested.
 *
 * `timeout` bounds how long the classifier waits for a verdict; `rtp_timeout`
 * bounds how long it waits for audio at all. Both are inside the vendor's allowed
 * ranges and were raised from 15/30 to 45/60 because the assistant speaks first:
 * a caller who answers only after the prompt, or speaks briefly, was being
 * declared `silence_timeout` at the same moment the name window closed. The
 * vendor's window now outlives the 5 s answer and 10 s phantom windows, and a
 * `silence_timeout` is still ignored when the transcript has speech.
 */
export const DEEPFAKE_DETECTION_TIMEOUT_SECONDS = 45;
export const DEEPFAKE_DETECTION_RTP_TIMEOUT_SECONDS = 60;

/**
 * Spec 014 RF-19 / Spec 017 RF-8: how long to wait before retrying a device dial
 * that Telnyx refused as an invalid destination.
 *
 * A direct-ring call spends its first second minting a credential and opening the
 * WebRTC socket, and Telnyx resolves the SIP identity at dial time. When the app
 * was cold, the dial arrives before that identity exists and is answered
 * `403 - Destination Number is invalid D11`. One retry covers the race; the caller
 * is hearing ringback throughout, so the delay is invisible.
 */
export const DIAL_RETRY_DELAY_MS = 900;

const DIAL_ATTEMPTS = 2;

/** The provider's wording for "that SIP identity cannot be resolved (yet)". */
const INVALID_DESTINATION_DETAIL = /D11|Destination Number is invalid/i;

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
   * Answering starts the assistant's side of the call: the prompt is spoken and
   * transcription opens on the inbound leg. It is best-effort like reject, for
   * the same reason: the caller must still acknowledge the webhook with HTTP 200.
   *
   * @returns true when Telnyx accepted the command, false on any failure.
   */
  async answerCall(
    callControlId: string,
    options: { deepfakeDetection?: boolean } = {},
  ): Promise<boolean> {
    if (options.deepfakeDetection !== true) {
      return this.postAction(callControlId, 'answer', {});
    }

    const body = {
      deepfake_detection: {
        enabled: true,
        // Spec 005 RF-11: the vendor's window has to outlive the assistant's
        // prompt and the caller's response, or a normal screened call is
        // declared silent before it has had a chance to speak.
        timeout: DEEPFAKE_DETECTION_TIMEOUT_SECONDS,
        rtp_timeout: DEEPFAKE_DETECTION_RTP_TIMEOUT_SECONDS,
      },
    };

    const answered = await this.postAction(callControlId, 'answer', body);
    if (answered) {
      return true;
    }

    // Spec 006 RF-8: a rejected parameter must never stop a call from being
    // answered. The retry is deliberately loud: it means the account or the API
    // does not accept deepfake detection, and every call is now going without it.
    this.logger.error(
      `Answer with deepfake detection was rejected for ${callControlId}; retrying without it.`,
    );
    return this.postAction(callControlId, 'answer', {});
  }

  /**
   * Spec 005 RF-3: `POST /v2/calls/{call_control_id}/actions/hangup`.
   *
   * A call that already ended answers 422 "no longer active". That is the normal
   * outcome when the caller hangs up first, so it is not an error.
   *
   * @returns true when Telnyx accepted the command, false on any failure.
   */
  async hangupCall(callControlId: string): Promise<boolean> {
    return this.postAction(callControlId, 'hangup', {}, { tolerateInactiveCall: true });
  }

  /**
   * Spec 021 RF-5: stop whatever audio is playing on the leg, including speech.
   *
   * Kept separate from {@link speak} because the assistant's own prompts use it
   * when the session ends; the injected phrase itself interrupts with the `stop`
   * parameter instead, so only one `call.speak.ended` is emitted.
   */
  async stopSpeaking(callControlId: string): Promise<boolean> {
    return this.postAction(callControlId, 'playback_stop', {}, { tolerateInactiveCall: true });
  }

  /**
   * Spec 008 RF-2: `POST /v2/calls/{call_control_id}/actions/playback_start`.
   *
   * Plays an asset to the caller, which is how the ringback comfort tone is
   * delivered while the user decides whether to take the call.
   */
  async startPlayback(
    callControlId: string,
    options: { audioUrl: string; loop?: number | 'infinity' },
  ): Promise<boolean> {
    return this.postAction(callControlId, 'playback_start', {
      audio_url: options.audioUrl,
      loop: options.loop ?? 1,
    });
  }

  /**
   * Spec 008 RF-2: `POST /v2/calls/{call_control_id}/actions/playback_stop`.
   *
   * A hangup webhook can race a stop on a leg that is already gone; that 422 is
   * expected and must not be logged as a carrier failure.
   */
  async stopPlayback(callControlId: string): Promise<boolean> {
    return this.postAction(callControlId, 'playback_stop', {}, { tolerateInactiveCall: true });
  }

  /**
   * Spec 008 RF-3: `POST /v2/calls/{call_control_id}/actions/bridge`.
   *
   * Bridges two existing legs. The path parameter is the leg bridged **into**; the
   * body names the other leg. Both are `call_control_id` values  - ETelnyx does not
   * take a SIP address here, so `otherLegId` is the WebRTC leg id the device
   * reported, not a configured destination.
   */
  async bridgeCall(callControlId: string, otherLegId: string): Promise<boolean> {
    return this.postAction(callControlId, 'bridge', {
      call_control_id: otherLegId,
    });
  }

  /**
   * Spec 014 (backend-dialled device leg): `POST /v2/calls`  - Ea dial, not a bridge.
   *
   * The backend places the device's leg itself: `to` is the user's own WebRTC
   * SIP identity (`sip:<gencred>@sip.telnyx.com`), the same INVITE a client
   * receives in the reference WebRTC app. The connection is the account's Call
   * Control app, whose `webhook_event_url` delivers the leg's `call.answered`
   * back here, which is what makes the bridge of two *existing* legs possible
   * without any client-reported ids.
   *
   * @returns the new leg's `call_control_id`, or null when Telnyx refused.
   */
  async dialSipEndpoint(connectionId: string, to: string, from: string): Promise<string | null> {
    if (!connectionId || !to) {
      return null;
    }

    for (let attempt = 1; attempt <= DIAL_ATTEMPTS; attempt += 1) {
      const result = await this.attemptDial(connectionId, to, from, attempt);
      if (result.legId !== undefined) {
        return result.legId;
      }
      if (!result.retry) {
        return null;
      }
      if (attempt < DIAL_ATTEMPTS) {
        await new Promise<void>((resolve) => setTimeout(resolve, DIAL_RETRY_DELAY_MS));
      }
    }

    return null;
  }

  /**
   * One dial attempt.
   *
   * Only an invalid-destination refusal is retried: the device may simply still be
   * registering. Every other refusal (auth, malformed request, provider outage) is
   * final, and retrying it would only delay the mailbox fallback.
   */
  private async attemptDial(
    connectionId: string,
    to: string,
    from: string,
    attempt: number,
  ): Promise<{ legId?: string | null; retry: boolean }> {
    const url = this.baseUrl;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          connection_id: connectionId,
          to,
          from,
        }),
      });

      if (!response.ok) {
        const detail = await this.readProviderDetail(response);
        const retry = response.status === 403 && INVALID_DESTINATION_DETAIL.test(detail);
        const suffix = retry
          ? ` (destination not resolvable yet, attempt ${attempt}/${DIAL_ATTEMPTS}${
              attempt < DIAL_ATTEMPTS ? ', retrying' : ''
            })`
          : '';
        this.logger.error(
          `Telnyx device leg dial for ${from} -> ${to} failed: HTTP ${response.status}${
            detail ? ` - ${detail}` : ''
          }${suffix}`,
        );
        return { retry };
      }

      const body = (await response.json()) as { data?: { call_control_id?: string } };
      const callControlId = body.data?.call_control_id ?? null;
      if (!callControlId) {
        this.logger.error('Telnyx device leg dial returned no call_control_id.');
      }
      return { legId: callControlId, retry: false };
    } catch (error) {
      this.logger.error(
        `Telnyx device leg dial for ${from} -> ${to} failed: ${(error as Error).message}`,
      );
      return { retry: false };
    }
  }

  /**
   * Spec 018 RF-2: `POST /v2/calls/{call_control_id}/actions/speak`.
   *
   * The voice is configured (`TELNYX_TTS_VOICE`), never hard-coded, and the
   * payload is plain text with `language: "es"`. A failed speak is silence, not a
   * reason to drop the call.
   *
   * `clientState` is diagnostic for now (Spec 021): Telnyx echoes it back on the
   * command's webhooks, and it is the only field that can distinguish an
   * interrupted utterance from the one that replaced it, because the events carry
   * no per-utterance id. Nothing branches on it yet.
   */
  async speak(
    callControlId: string,
    text: string,
    options: { stopCurrent?: boolean; clientState?: Record<string, unknown> } = {},
  ): Promise<boolean> {
    const voice = this.configService.get<string>('TELNYX_TTS_VOICE') || '';
    return this.postAction(callControlId, 'speak', {
      payload: text,
      voice,
      language: 'es',
      payload_type: 'text',
      // Spec 021 RF-5: Telnyx interrupts and speaks in one command. Doing it as
      // `playback_stop` + `speak` would emit two `call.speak.ended` events, and the
      // first one would be mistaken for the end of the injected phrase.
      ...(options.stopCurrent === true ? { stop: 'all' } : {}),
      ...(options.clientState !== undefined
        ? {
            client_state: Buffer.from(JSON.stringify(options.clientState)).toString(
              'base64',
            ),
          }
        : {}),
    });
  }

  /**
   * Spec 018 RF-6: start inbound-only real-time transcription.
   *
   * `inbound_track` keeps the assistant's own TTS out of the transcript. The
   * stream itself arrives as `call.transcription` webhooks.
   */
  async startTranscription(callControlId: string): Promise<boolean> {
    const engine = this.configService.get<string>('TELNYX_STT_ENGINE') || 'Telnyx';
    const model =
      this.configService.get<string>('TELNYX_STT_MODEL') ||
      'openai/whisper-large-v3-turbo';

    const started = await this.postAction(callControlId, 'transcription_start', {
      // The Call Control command requires these top-level fields.
      language: 'es',
      transcription_engine: engine,
      model,
      // Kept for engines that read the richer config block.
      transcription_engine_config: {
        language: 'es',
        model,
        interim_results: true,
      },
      transcription_tracks: 'inbound',
    });
    if (started) {
      this.logger.log(`Transcription started for ${callControlId} (${engine}:${model}).`);
    }
    return started;
  }

  /** Spec 019: stop the transcription on reject, hangup or transfer. */
  async stopTranscription(callControlId: string): Promise<boolean> {
    return this.postAction(
      callControlId,
      'transcription_stop',
      {},
      { tolerateInactiveCall: true },
    );
  }

  /** Spec 019: start the mailbox recording on the inbound track. */
  async startRecording(callControlId: string): Promise<boolean> {
    return this.postAction(callControlId, 'record_start', {
      format: 'mp3',
      channels: 'single',
      // Spec 019 RF-5: the mailbox greeting tells the caller to speak *after the
      // tone*, so the tone has to exist. `play_beep` is the carrier's own alert,
      // not an asset: it needs no public URL, so it cannot fail to download the
      // way `RINGBACK_TONE_URL` can, and it plays on the carrier leg the caller
      // is already attached to.
      play_beep: true,
      max_length: 120,
      recording_track: 'inbound',
    });
  }

  async stopRecording(callControlId: string): Promise<boolean> {
    return this.postAction(
      callControlId,
      'record_stop',
      {},
      { tolerateInactiveCall: true },
    );
  }

  /**
   * Spec 019 RF-28: a fresh provider URL for an existing recording.
   *
   * The URL stored at `call.recording.saved` is a temporary provider link. The
   * recording itself survives, so a device that downloads later asks for a new
   * link by `recording_id` instead of failing on the expired one. A missing
   * recording (404) is not an error: the cloud copy is genuinely gone.
   */
  async getRecordingUrl(recordingId: string): Promise<string | null> {
    if (!recordingId) {
      return null;
    }

    try {
      const response = await fetch(
        `https://api.telnyx.com/v2/recordings/${encodeURIComponent(recordingId)}`,
        {
          headers: { Authorization: `Bearer ${this.apiKey}` },
        },
      );
      if (!response.ok) {
        if (response.status === 404) {
          this.logger.debug(`Telnyx recording ${recordingId} is no longer available.`);
        } else {
          const detail = await this.readProviderDetail(response);
          this.logger.warn(
            `Telnyx recording ${recordingId} lookup failed: HTTP ${response.status}${
              detail ? ` - ${detail}` : ''
            }`,
          );
        }
        return null;
      }

      const body = (await response.json()) as {
        data?: {
          public_recording_urls?: unknown;
          download_urls?: unknown;
        };
      };

      // `public_recording_urls` is the HTTP copy; `download_urls` is the other
      // signed form. Both are temporary, and both are refreshed by this lookup.
      return (
        this.pickRecordingPlaybackUrl(body.data?.public_recording_urls) ??
        this.pickRecordingPlaybackUrl(body.data?.download_urls)
      );
    } catch (error) {
      this.logger.warn(
        `Telnyx recording ${recordingId} lookup failed: ${(error as Error).message}`,
      );
      return null;
    }
  }

  private pickRecordingPlaybackUrl(raw: unknown): string | null {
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

  /** Spec 019 RF-10: delete the provider copy after the device confirms the download. */
  async deleteRecording(recordingId: string): Promise<boolean> {    if (!recordingId) {
      return false;
    }
    try {
      const response = await fetch(
        `https://api.telnyx.com/v2/recordings/${encodeURIComponent(recordingId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${this.apiKey}` },
        },
      );
      if (!response.ok && response.status !== 404) {
        const detail = await this.readProviderDetail(response);
        this.logger.error(
          `Telnyx recording ${recordingId} delete failed: HTTP ${response.status}${
            detail ? ` - ${detail}` : ''
          }`,
        );
        return false;
      }
      return true;
    } catch (error) {
      this.logger.error(
        `Telnyx recording ${recordingId} delete failed: ${(error as Error).message}`,
      );
      return false;
    }
  }

  /** Shared transport for the simple command actions above. */
  private async postAction(
    callControlId: string,
    action: string,
    body: Record<string, unknown>,
    options: { tolerateInactiveCall?: boolean } = {},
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

        if (
          options.tolerateInactiveCall &&
          response.status === 422 &&
          /no longer active/i.test(detail)
        ) {
          this.logger.debug(
            `Telnyx ${action} for ${callControlId} skipped: the call is already inactive.`,
          );
          return false;
        }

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
