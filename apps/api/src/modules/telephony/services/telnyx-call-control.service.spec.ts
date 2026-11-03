import { ConfigService } from '@nestjs/config';

import {
  DEEPFAKE_DETECTION_RTP_TIMEOUT_SECONDS,
  DEEPFAKE_DETECTION_TIMEOUT_SECONDS,
  TelnyxCallControlService,
} from './telnyx-call-control.service';

const CALL_ID = 'v3:answer-1';

/**
 * Spec 006 RF-1, RF-2, RF-8: the answer command carries the deepfake request, and a
 * carrier that rejects it must not cost us the call.
 *
 * `postAction` goes through the global `fetch`, so the transport is stubbed instead
 * of the service: the assertions are about the body Telnyx receives, which is
 * exactly the assumption this repository cannot verify offline.
 */
function harness() {
  const responses: Array<{ ok: boolean; status: number; text?: string }> = [];
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];

  const fetchMock = jest.fn(async (url: string, init: { body: string }) => {
    calls.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
    const next = responses.shift() ?? { ok: true, status: 200 };
    return {
      ok: next.ok,
      status: next.status,
      text: async () => next.text ?? '',
    };
  });

  global.fetch = fetchMock as unknown as typeof fetch;

  const config = { get: jest.fn().mockReturnValue('test-key') } as unknown as ConfigService;
  const service = new TelnyxCallControlService(config);

  return { service, calls, responses };
}

describe('TelnyxCallControlService answer (Spec 006)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('answers plainly when detection is not requested', async () => {
    const { service, calls } = harness();

    await expect(service.answerCall(CALL_ID)).resolves.toBe(true);

    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({});
  });

  it('requests the carrier classification with the decided timeouts (RF-2)', async () => {
    const { service, calls } = harness();

    await service.answerCall(CALL_ID, { deepfakeDetection: true });

    expect(calls[0].url).toContain(`/${encodeURIComponent(CALL_ID)}/actions/answer`);
    expect(calls[0].body).toEqual({
      deepfake_detection: {
        enabled: true,
        timeout: DEEPFAKE_DETECTION_TIMEOUT_SECONDS,
        rtp_timeout: DEEPFAKE_DETECTION_RTP_TIMEOUT_SECONDS,
      },
    });
    expect(DEEPFAKE_DETECTION_TIMEOUT_SECONDS).toBe(45);
    expect(DEEPFAKE_DETECTION_RTP_TIMEOUT_SECONDS).toBe(60);
  });

  it('retries without the option when the carrier rejects it (RF-8)', async () => {
    const { service, calls, responses } = harness();
    responses.push({ ok: false, status: 422, text: '{"errors":[{"detail":"unsupported parameter"}]}' });
    responses.push({ ok: true, status: 200 });

    await expect(service.answerCall(CALL_ID, { deepfakeDetection: true })).resolves.toBe(true);

    // Two attempts: the one with detection, then the plain answer that keeps the
    // call alive.
    expect(calls).toHaveLength(2);
    expect(calls[0].body).toHaveProperty('deepfake_detection');
    expect(calls[1].body).toEqual({});
  });
});

/**
 * Spec 019 RF-5: the mailbox greeting says "deja tu mensaje después del tono", so
 * the recording command must ask the carrier for that tone. It was sent as
 * `play_beep: false`, which left the prompt promising a sound that never played.
 */
describe('TelnyxCallControlService startRecording (Spec 019 RF-5)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('asks the carrier for the beep the greeting promises', async () => {
    const { service, calls } = harness();

    await expect(service.startRecording(CALL_ID)).resolves.toBe(true);

    expect(calls[0].url).toContain(`/${encodeURIComponent(CALL_ID)}/actions/record_start`);
    expect(calls[0].body).toEqual({
      format: 'mp3',
      channels: 'single',
      play_beep: true,
      max_length: 120,
      recording_track: 'inbound',
    });
  });
});
