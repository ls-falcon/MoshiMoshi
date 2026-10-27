import { Controller, Get, Header, StreamableFile } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';

import {
  VOICEMAIL_GREETING_TONE_CONTENT_TYPE,
  VOICEMAIL_GREETING_TONE_WAV,
} from './voicemail-greeting-tone';

/**
 * Serves the self-hosted greeting cue a caller hears when the call is handed to
 * the mailbox (Spec 019 RF-5).
 *
 * Public for the same reason as the ringback route: Telnyx fetches it out of
 * band without a user token, and the asset is a fixed generated cue, not user
 * data. Excluded from the OpenAPI document, which describes the client API.
 */
@ApiExcludeController()
@Controller('telephony')
export class VoicemailGreetingToneController {
  @Get('voicemail-greeting.wav')
  @Header('Content-Type', VOICEMAIL_GREETING_TONE_CONTENT_TYPE)
  @Header('Content-Length', String(VOICEMAIL_GREETING_TONE_WAV.byteLength))
  @Header('Cache-Control', 'public, max-age=86400, immutable')
  tone(): StreamableFile {
    // See RingbackToneController: a Buffer return is JSON-serialized, so the
    // raw bytes must go through StreamableFile for Telnyx to decode a WAV.
    return new StreamableFile(VOICEMAIL_GREETING_TONE_WAV, {
      type: VOICEMAIL_GREETING_TONE_CONTENT_TYPE,
      length: VOICEMAIL_GREETING_TONE_WAV.byteLength,
    });
  }
}
