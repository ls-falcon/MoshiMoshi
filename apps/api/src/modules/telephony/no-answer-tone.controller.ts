import { Controller, Get, Header, StreamableFile } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';

import { NO_ANSWER_TONE_CONTENT_TYPE, NO_ANSWER_TONE_WAV } from './no-answer-tone';

/**
 * Serves the self-hosted goodbye asset Telnyx fetches when an offer expires
 * unanswered (Spec 009 RF-8, RF-24).
 *
 * Public for the same reason as the ringback route: Telnyx fetches it out of
 * band without a user token, and the asset is a fixed generated tone, not user
 * data. Excluded from the OpenAPI document, which describes the client API.
 */
@ApiExcludeController()
@Controller('telephony')
export class NoAnswerToneController {
  @Get('no-answer.wav')
  @Header('Content-Type', NO_ANSWER_TONE_CONTENT_TYPE)
  @Header('Content-Length', String(NO_ANSWER_TONE_WAV.byteLength))
  @Header('Cache-Control', 'public, max-age=86400, immutable')
  tone(): StreamableFile {
    // See RingbackToneController: a Buffer return is JSON-serialized, so the
    // raw bytes must go through StreamableFile for Telnyx to decode a WAV.
    return new StreamableFile(NO_ANSWER_TONE_WAV, {
      type: NO_ANSWER_TONE_CONTENT_TYPE,
      length: NO_ANSWER_TONE_WAV.byteLength,
    });
  }
}
