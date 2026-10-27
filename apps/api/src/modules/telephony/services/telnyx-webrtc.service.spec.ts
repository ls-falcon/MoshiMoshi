import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  EPHEMERAL_TOKEN_TTL_SECONDS,
  TelnyxWebRtcService,
} from './telnyx-webrtc.service';

/**
 * Spec 003 unit suite for the upstream Telnyx boundary (RF-1, RF-2, RF-7,
 * RF-10, RF-12, RF-13).
 *
 * The Telnyx REST API is the only external boundary here, so it is replaced by a
 * `fetch` spy. The assertions are deliberately about what leaves the process:
 * the TTL that is requested, and the guarantee that neither the master API key
 * nor the issued token is ever logged or returned alongside the master secret.
 */

const API_KEY = 'KEY_TEST_MOCK_SECRET';
const CONNECTION_ID = 'connection-uuid-4321';
const CREDENTIAL_ID = 'cred-uuid-9876';
const SIP_USERNAME = 'gencred-e2e-mock';
const ACCESS_TOKEN = 'eyJhbGciOiJIUzUxMiJ9.payload.signature';

describe('TelnyxWebRtcService', () => {
  let service: TelnyxWebRtcService;
  let fetchSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    const configService = {
      get: jest.fn((key: string) => {
        if (key === 'TELNYX_API_KEY') return API_KEY;
        if (key === 'TELNYX_CONNECTION_ID') return CONNECTION_ID;
        return null;
      }),
    } as unknown as ConfigService;

    service = new TelnyxWebRtcService(configService);
    fetchSpy = jest.spyOn(global, 'fetch');
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function mockCredentialThenToken(): void {
    fetchSpy
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ data: { id: CREDENTIAL_ID, sip_username: SIP_USERNAME } }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        text: async () => ACCESS_TOKEN,
      } as Response);
  }

  it('creates a credential bound to the connection and exchanges it for a token (RF-1)', async () => {
    mockCredentialThenToken();

    const result = await service.issueEphemeralToken('+18005550100');

    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      'https://api.telnyx.com/v2/telephony_credentials',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: `Bearer ${API_KEY}`,
          'Content-Type': 'application/json',
        }),
      }),
    );

    const createBody = JSON.parse(
      (fetchSpy.mock.calls[0][1] as RequestInit).body as string,
    ) as Record<string, unknown>;
    expect(createBody).toMatchObject({ connection_id: CONNECTION_ID });
    expect(createBody.name).toContain('+18005550100');

    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      `https://api.telnyx.com/v2/telephony_credentials/${CREDENTIAL_ID}/token`,
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: `Bearer ${API_KEY}` }),
      }),
    );

    expect(result.token).toBe(ACCESS_TOKEN);
    expect(result.credentialId).toBe(CREDENTIAL_ID);
    expect(result.sipUsername).toBe(SIP_USERNAME);
  });

  it('accepts a JSON-encoded token body as a provider variant (RF-1)', async () => {
    fetchSpy
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ data: { id: CREDENTIAL_ID } }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        text: async () => JSON.stringify(ACCESS_TOKEN),
      } as Response);

    const result = await service.issueEphemeralToken('+18005550100');

    expect(result.token).toBe(ACCESS_TOKEN);
    // A provider response without the SIP identity must not fail issuance; the
    // client is the one that refuses to dial without it.
    expect(result.sipUsername).toBe('');
  });

  it('requests a lifetime that does not exceed 3600 seconds (RF-12)', async () => {
    mockCredentialThenToken();
    const before = Date.now();

    const result = await service.issueEphemeralToken('+18005550100');

    const lifetimeSeconds = (result.expiresAt.getTime() - before) / 1000;
    expect(lifetimeSeconds).toBeLessThanOrEqual(EPHEMERAL_TOKEN_TTL_SECONDS);
    expect(lifetimeSeconds).toBeGreaterThan(EPHEMERAL_TOKEN_TTL_SECONDS - 5);

    const createBody = JSON.parse(
      (fetchSpy.mock.calls[0][1] as RequestInit).body as string,
    ) as Record<string, unknown>;
    expect(new Date(createBody.expires_at as string).getTime()).toBe(result.expiresAt.getTime());
  });

  it('rejects with a 503 and logs the diagnostic when credential creation fails (RF-7)', async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: false,
      status: 422,
      json: async () => ({ errors: [{ detail: 'invalid connection_id' }] }),
    } as unknown as Response);

    await expect(service.issueEphemeralToken('+18005550100')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(errorSpy).toHaveBeenCalled();
    const logged = errorSpy.mock.calls.map((call) => String(call[0])).join(' ');
    expect(logged).toContain('invalid connection_id');
    expect(logged).not.toContain(API_KEY);
  });

  it('rejects with a 503 when the token exchange fails (RF-7)', async () => {
    fetchSpy
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ data: { id: CREDENTIAL_ID } }),
      } as Response)
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ errors: [{ detail: 'provider exploded' }] }),
      } as unknown as Response);

    await expect(service.issueEphemeralToken('+18005550100')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    const logged = errorSpy.mock.calls.map((call) => String(call[0])).join(' ');
    expect(logged).not.toContain(API_KEY);
  });

  it('fails closed to a 503 when the provider is unreachable (RF-7)', async () => {
    fetchSpy.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    await expect(service.issueEphemeralToken('+18005550100')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('never returns or logs the master API key (RF-2, RF-10)', async () => {
    mockCredentialThenToken();

    const result = await service.issueEphemeralToken('+18005550100');

    expect(JSON.stringify(result)).not.toContain(API_KEY);
    const logged = errorSpy.mock.calls.map((call) => String(call[0])).join(' ');
    expect(logged).not.toContain(API_KEY);
  });
});
