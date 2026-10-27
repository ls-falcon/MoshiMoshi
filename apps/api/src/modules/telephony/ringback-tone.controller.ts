import { Controller, Get, Header, StreamableFile } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';

import { RINGBACK_TONE_CONTENT_TYPE, RINGBACK_TONE_WAV } from './ringback-tone';

/**
 * Spec 009 RF-19: serves the self-hosted ringback asset that Telnyx fetches to
 * play comfort audio to the caller.
 *
 * Deliberately unauthenticated: Telnyx has no user token and fetches the URL
 * out of band, so the asset is public the way `/health` is. It exposes no user
 * data — a fixed, generated tone — so there is nothing to protect. The route is
 * excluded from the OpenAPI document, which describes the client-facing API.
 */
@ApiExcludeController()
@Controller('telephony')
export class RingbackToneController {
  @Get('ringback.wav')
  @Header('Content-Type', RINGBACK_TONE_CONTENT_TYPE)
  @Header('Content-Length', String(RINGBACK_TONE_WAV.byteLength))
  @Header('Cache-Control', 'public, max-age=86400, immutable')
  tone(): StreamableFile {
    // A raw Buffer return would be JSON-serialized as `{"type":"Buffer",...}`,
    // so Telnyx would fetch a JSON document with an audio Content-Type. The
    // StreamableFile adapter writes the bytes unchanged.
    return new StreamableFile(RINGBACK_TONE_WAV, {
      type: RINGBACK_TONE_CONTENT_TYPE,
      length: RINGBACK_TONE_WAV.byteLength,
    });
  }
}
