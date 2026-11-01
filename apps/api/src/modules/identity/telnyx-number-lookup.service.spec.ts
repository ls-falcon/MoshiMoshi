import type { ConfigService } from '@nestjs/config';

import {
  LOOKUP_TIMEOUT_MS,
  TelnyxNumberLookupService,
  mapLineType,
  mapLookupRecord,
} from './telnyx-number-lookup.service';

function config(key: string | undefined): ConfigService {
  return { get: jest.fn(() => key) } as unknown as ConfigService;
}

describe('TelnyxNumberLookupService (Spec 016 RF-1, RF-2)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('maps the vendor line-type vocabulary (RF-2)', () => {
    expect(mapLineType('mobile')).toBe('MOBILE');
    expect(mapLineType('Wireless')).toBe('MOBILE');
    expect(mapLineType('landline')).toBe('FIXED');
    expect(mapLineType('fixed line')).toBe('FIXED');
    expect(mapLineType('voip')).toBe('VOIP');
    expect(mapLineType('something-else')).toBe('UNKNOWN');
    expect(mapLineType(undefined)).toBe('UNKNOWN');
  });

  it('reads carrier name and type, falling back to portability (RF-1)', () => {
    expect(
      mapLookupRecord({
        carrier: { name: 'Telefónica del Perú', type: 'mobile' },
      }),
    ).toEqual({ carrier: 'Telefónica del Perú', lineType: 'MOBILE' });

    expect(
      mapLookupRecord({
        portability: { line_type: 'voip' },
      }),
    ).toEqual({ carrier: null, lineType: 'VOIP' });
  });

  it('queries the documented endpoint with the API key (RF-1, RF-4)', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { carrier: { name: 'Claro', type: 'mobile' } } }),
    });
    global.fetch = fetchMock as never;

    const service = new TelnyxNumberLookupService(config('KEY'));

    await expect(service.lookup('+51999999999')).resolves.toEqual({
      carrier: 'Claro',
      lineType: 'MOBILE',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.telnyx.com/v2/number_lookup/%2B51999999999?type=carrier',
      expect.objectContaining({
        headers: { Authorization: 'Bearer KEY' },
        signal: expect.anything(),
      }),
    );
  });

  it('returns null without a key, on an error response, and on a transport failure (RF-9)', async () => {
    await expect(new TelnyxNumberLookupService(config('')).lookup('+1')).resolves.toBeNull();

    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 429 }) as never;
    await expect(new TelnyxNumberLookupService(config('KEY')).lookup('+1')).resolves.toBeNull();

    global.fetch = jest.fn().mockRejectedValue(new Error('network down')) as never;
    await expect(new TelnyxNumberLookupService(config('KEY')).lookup('+1')).resolves.toBeNull();
  });

  it('caps the request below the one-second display budget (RF-16)', () => {
    expect(LOOKUP_TIMEOUT_MS).toBeLessThan(1000);
  });
});
