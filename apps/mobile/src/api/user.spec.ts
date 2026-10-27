import { apiClient } from './client';
import { fetchUserProfile, updateUserProfile, USER_PROFILE_PATH } from './user';

jest.mock('./client', () => ({ apiClient: { get: jest.fn(), patch: jest.fn() } }));

const mockGet = apiClient.get as unknown as jest.Mock;
const mockPatch = apiClient.patch as unknown as jest.Mock;

const PROFILE = {
  userId: 7,
  email: 'maria@example.com',
  firstName: 'María',
  lastName: 'Quispe',
  telnyxNumber: '+18005550100',
};

describe('user API client (GET /users/me)', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPatch.mockReset();
  });

  it('reads the profile under the bearer header with no user id parameter', async () => {
    mockGet.mockResolvedValue({ data: { statusCode: 200, data: PROFILE, message: 'ok' } });

    await expect(fetchUserProfile('access-token')).resolves.toEqual(PROFILE);

    expect(mockGet).toHaveBeenCalledWith(USER_PROFILE_PATH, {
      headers: { Authorization: 'Bearer access-token' },
    });
  });

  it('unwraps the standard response envelope', async () => {
    mockGet.mockResolvedValue({ data: { statusCode: 200, data: PROFILE, message: 'ok' } });

    await expect(fetchUserProfile('access-token')).resolves.toMatchObject({
      telnyxNumber: '+18005550100',
    });
  });

  it('rejects rather than swallowing a transport failure', async () => {
    mockGet.mockRejectedValue(new Error('network down'));

    await expect(fetchUserProfile('access-token')).rejects.toThrow('network down');
  });
});

describe('user API client (PATCH /users/me)', () => {
  beforeEach(() => {
    mockPatch.mockReset();
  });

  it('sends the trimmed names under the bearer header and unwraps the profile', async () => {
    mockPatch.mockResolvedValue({ data: { statusCode: 200, data: PROFILE, message: 'ok' } });

    await expect(
      updateUserProfile('access-token', { firstName: 'María', lastName: 'Quispe' }),
    ).resolves.toEqual(PROFILE);

    expect(mockPatch).toHaveBeenCalledWith(
      USER_PROFILE_PATH,
      { firstName: 'María', lastName: 'Quispe' },
      { headers: { Authorization: 'Bearer access-token' } },
    );
  });

  it('rejects rather than swallowing a validation failure', async () => {
    mockPatch.mockRejectedValue({ response: { status: 400 } });

    await expect(updateUserProfile('access-token', { firstName: '', lastName: '' })).rejects.toBeDefined();
  });
});
