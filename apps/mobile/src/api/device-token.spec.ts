import { apiClient } from './client';
import { clearDeviceToken, DEVICE_TOKEN_PATH, registerDeviceToken } from './device-token';

jest.mock('./client', () => ({ apiClient: { patch: jest.fn(), delete: jest.fn() } }));

const mockPatch = apiClient.patch as unknown as jest.Mock;
const mockDelete = apiClient.delete as unknown as jest.Mock;

describe('device token API client (Spec 009 RF-13, RF-16)', () => {
  beforeEach(() => {
    mockPatch.mockReset();
    mockDelete.mockReset();
  });

  it('registers the token under the bearer header and sends no user id (RF-13)', async () => {
    mockPatch.mockResolvedValue({ data: { statusCode: 200, data: null, message: 'ok' } });

    await registerDeviceToken('access-token', 'device-token-abc');

    expect(mockPatch).toHaveBeenCalledWith(
      DEVICE_TOKEN_PATH,
      { fcmToken: 'device-token-abc' },
      { headers: { Authorization: 'Bearer access-token' } },
    );
  });

  it('clears the token under the bearer header on sign-out (RF-16)', async () => {
    mockDelete.mockResolvedValue({ data: { statusCode: 200, data: null, message: 'ok' } });

    await clearDeviceToken('access-token');

    expect(mockDelete).toHaveBeenCalledWith(DEVICE_TOKEN_PATH, {
      headers: { Authorization: 'Bearer access-token' },
    });
  });

  it('rejects rather than swallowing a transport failure (RF-13)', async () => {
    mockPatch.mockRejectedValue(new Error('network down'));

    await expect(registerDeviceToken('access-token', 'device-token-abc')).rejects.toThrow(
      'network down',
    );
  });
});
