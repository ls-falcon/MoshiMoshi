import { TelnyxVerifyService } from './telnyx-verify.service';
import { ConfigService } from '@nestjs/config';

describe('TelnyxVerifyService', () => {
  let service: TelnyxVerifyService;
  let mockConfigService: Partial<ConfigService>;
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'TELNYX_API_KEY') return 'KEY_TEST_MOCK_SECRET';
        if (key === 'TELNYX_VERIFY_PROFILE_ID') return 'verify-profile-uuid-1234';
        return null;
      }),
    };

    service = new TelnyxVerifyService(mockConfigService as ConfigService);
    fetchSpy = jest.spyOn(global, 'fetch');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('dispatches SMS verification code via Telnyx Verify API', async () => {
    const mockResponse = {
      data: {
        id: 'verification-uuid-abc-123',
        status: 'pending',
        phone_number: '+51999999999',
      },
    };

    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => mockResponse,
    } as Response);

    const result = await service.sendVerificationCode('+51999999999');

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.telnyx.com/v2/verifications/by_phone_number/sms',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer KEY_TEST_MOCK_SECRET',
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({
          phone_number: '+51999999999',
          verify_profile_id: 'verify-profile-uuid-1234',
        }),
      }),
    );

    expect(result.verificationId).toBe('verification-uuid-abc-123');
    expect(result.status).toBe('pending');
  });

  it('verifies a submitted code using Telnyx Verify API action endpoint', async () => {
    const mockResponse = {
      data: {
        response_code: 'accepted',
        status: 'accepted',
        phone_number: '+51999999999',
      },
    };

    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => mockResponse,
    } as Response);

    const result = await service.verifyCode('+51999999999', '123456');

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.telnyx.com/v2/verifications/by_phone_number/actions/verify',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer KEY_TEST_MOCK_SECRET',
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({
          phone_number: '+51999999999',
          code: '123456',
        }),
      }),
    );

    expect(result.status).toBe('accepted');
  });

  it('handles invalid code rejection from Telnyx Verify API', async () => {
    const mockResponse = {
      data: {
        response_code: 'incorrect_code',
        status: 'rejected',
        phone_number: '+51999999999',
      },
    };

    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => mockResponse,
    } as Response);

    const result = await service.verifyCode('+51999999999', '000000');

    expect(result.status).toBe('rejected');
  });

  it('throws an exception when Telnyx Verify API is unreachable or returns 500', async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      json: async () => ({ errors: [{ detail: 'Telnyx service unavailable' }] }),
    } as Response);

    await expect(service.sendVerificationCode('+51999999999')).rejects.toThrow();
  });

  /**
   * RF-13 branches on the attempt limit, which is a property of the Telnyx
   * Verify profile (RF-9) and therefore only ever observable as a response code.
   * The four documented values come from the Telnyx Verify quickstart reference.
   */
  describe('outcome discrimination (RF-9, RF-12, RF-13)', () => {
    async function verifyWithResponseCode(responseCode: string) {
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: { response_code: responseCode, phone_number: '+51999999999' } }),
      } as Response);
      return service.verifyCode('+51999999999', '123456');
    }

    it('reports "accepted" when Telnyx matches the code', async () => {
      const result = await verifyWithResponseCode('accepted');

      expect(result.outcome).toBe('accepted');
      expect(result.status).toBe('accepted');
    });

    it('reports "rejected" when the code does not match', async () => {
      const result = await verifyWithResponseCode('rejected');

      expect(result.outcome).toBe('rejected');
      expect(result.status).toBe('rejected');
    });

    it('reports "expired" when the session passed its timeout', async () => {
      const result = await verifyWithResponseCode('expired');

      expect(result.outcome).toBe('expired');
      expect(result.status).toBe('rejected');
    });

    it('reports "max_attempts_exceeded" when the profile attempt limit is hit', async () => {
      const result = await verifyWithResponseCode('max_attempts_exceeded');

      expect(result.outcome).toBe('max_attempts_exceeded');
      expect(result.status).toBe('rejected');
    });

    it('treats an unrecognised response code as a plain rejection', async () => {
      const result = await verifyWithResponseCode('some_new_telnyx_code');

      expect(result.outcome).toBe('rejected');
    });

    it('preserves the raw response code for logging and telemetry', async () => {
      const result = await verifyWithResponseCode('max_attempts_exceeded');

      expect(result.responseCode).toBe('max_attempts_exceeded');
    });
  });
});
