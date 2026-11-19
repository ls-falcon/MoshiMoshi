import { ConfigService } from '@nestjs/config';

import {
  DEEPFAKE_DETECTION_RTP_TIMEOUT_SECONDS,
  DEEPFAKE_DETECTION_TIMEOUT_SECONDS,
  DIAL_RETRY_DELAY_MS,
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
  const responses: Array<{ ok: boolean; status: number; text?: string; json?: unknown }> = [];
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];

  const fetchMock = jest.fn(async (url: string, init?: { body?: string }) => {
    calls.push({
      url,
      body: init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {},
    });
    const next = responses.shift() ?? { ok: true, status: 200 };
    return {
      ok: next.ok,
      status: next.status,
      text: async () => next.text ?? '',
      json: async () => next.json ?? {},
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
 * Spec 021 (diagnostic): the speak command's `client_state` is what the carrier
 * echoes on `call.speak.ended`. The encoding is asserted here because a wrong
 * one fails silently: the event simply arrives without a usable token and the
 * correlation question stays unanswered.
 */describe('TelnyxCallControlService speak (Spec 021)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('encodes the client state as base64 of the JSON it was given', async () => {
    const { service, calls } = harness();

    await expect(
      service.speak(CALL_ID, 'Hola', { clientState: { k: 'inject', n: 4 } }),
    ).resolves.toBe(true);

    expect(calls[0].body).toMatchObject({
      payload: 'Hola',
      language: 'es',
      client_state: Buffer.from(JSON.stringify({ k: 'inject', n: 4 })).toString('base64'),
    });
  });

  it('omits the field when the caller did not provide a token', async () => {
    const { service, calls } = harness();

    await service.speak(CALL_ID, 'Hola');

    expect(calls[0].body).not.toHaveProperty('client_state');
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

describe('TelnyxCallControlService dial (Spec 014 RF-19)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  interface DialResponse {
    status: number;
    detail?: string;
    legId?: string;
  }

  function dialHarness(responses: DialResponse[]) {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = jest.fn(async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>);
      const next = responses.shift() ?? { status: 200, legId: 'v3:leg' };
      const ok = next.status >= 200 && next.status < 300;
      return {
        ok,
        status: next.status,
        json: async () =>
          ok
            ? { data: { call_control_id: next.legId } }
            : { errors: [{ detail: next.detail }] },
      };
    });

    global.fetch = fetchMock as unknown as typeof fetch;
    const config = { get: jest.fn().mockReturnValue('test-key') } as unknown as ConfigService;
    return { service: new TelnyxCallControlService(config), bodies, fetchMock };
  }

  const TO = 'sip:gencred-1@sip.telnyx.com';
  const FROM = '+13135403422';

  it('retries once when the dialled identity is not resolvable yet (D11)', async () => {
    jest.useFakeTimers();
    const { service, fetchMock } = dialHarness([
      {
        status: 403,
        detail: 'Destination Number is invalid D11. The destination number is invalid.',
      },
      { status: 200, legId: 'v3:leg-1' },
    ]);

    const pending = service.dialSipEndpoint('app-1', TO, FROM);
    await jest.advanceTimersByTimeAsync(DIAL_RETRY_DELAY_MS + 10);

    await expect(pending).resolves.toBe('v3:leg-1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry a refusal that is not about the destination', async () => {
    jest.useFakeTimers();
    const { service, fetchMock } = dialHarness([
      { status: 403, detail: 'Caller Origination Number is Invalid D35' },
    ]);

    const pending = service.dialSipEndpoint('app-1', TO, FROM);
    await jest.advanceTimersByTimeAsync(0);

    await expect(pending).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up after the single retry instead of looping', async () => {
    jest.useFakeTimers();
    const { service, fetchMock } = dialHarness([
      { status: 403, detail: 'Destination Number is invalid D11' },
      { status: 403, detail: 'Destination Number is invalid D11' },
    ]);

    const pending = service.dialSipEndpoint('app-1', TO, FROM);
    await jest.advanceTimersByTimeAsync(DIAL_RETRY_DELAY_MS * 4);

    await expect(pending).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

/**
 * Spec 019 RF-28: the stored provider URL expires, so a later download asks the
 * provider for a fresh link by `recording_id`.
 */
describe('TelnyxCallControlService recording URL (Spec 019)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('returns the fresh public mp3 URL for an existing recording', async () => {
    const { service, responses } = harness();
    responses.push({
      ok: true,
      status: 200,
      json: {
        data: {
          public_recording_urls: {
            mp3: 'https://media.telnyx.example/fresh.mp3',
            wav: 'https://media.telnyx.example/fresh.wav',
          },
        },
      },
    });

    await expect(service.getRecordingUrl('rec-1')).resolves.toBe(
      'https://media.telnyx.example/fresh.mp3',
    );
  });

  it('falls back to download_urls when only the signed form is present', async () => {
    const { service, responses } = harness();
    responses.push({
      ok: true,
      status: 200,
      json: {
        data: {
          download_urls: { mp3: 'https://media.telnyx.example/download.mp3' },
        },
      },
    });

    await expect(service.getRecordingUrl('rec-1')).resolves.toBe(
      'https://media.telnyx.example/download.mp3',
    );
  });

  it('returns null when the provider no longer has the recording', async () => {
    const { service, responses } = harness();
    responses.push({ ok: false, status: 404 });

    await expect(service.getRecordingUrl('rec-1')).resolves.toBeNull();
  });
});