import * as SecureStore from 'expo-secure-store';

import {
  ACCESS_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  USER_ID_KEY,
  clearTokens,
  getAccessToken,
  getRefreshToken,
  getUserId,
  saveTokens,
} from './token-storage';

jest.mock('expo-secure-store', () => ({
  setItemAsync: jest.fn(),
  getItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

const setItemAsync = SecureStore.setItemAsync as jest.Mock;
const getItemAsync = SecureStore.getItemAsync as jest.Mock;
const deleteItemAsync = SecureStore.deleteItemAsync as jest.Mock;

const SESSION = { userId: 7, accessToken: 'access.token', refreshToken: 'refresh.token' };

describe('session storage (RF-22)', () => {
  let store: Map<string, string>;

  beforeEach(() => {
    jest.clearAllMocks();
    store = new Map<string, string>();
    setItemAsync.mockImplementation(async (key: string, value: string) => {
      store.set(key, value);
    });
    getItemAsync.mockImplementation(async (key: string) => store.get(key) ?? null);
    deleteItemAsync.mockImplementation(async (key: string) => {
      store.delete(key);
    });
  });

  it('persists the user id and both tokens to hardware-backed SecureStore', async () => {
    await saveTokens(SESSION);

    expect(setItemAsync).toHaveBeenCalledWith(USER_ID_KEY, '7');
    expect(setItemAsync).toHaveBeenCalledWith(ACCESS_TOKEN_KEY, 'access.token');
    expect(setItemAsync).toHaveBeenCalledWith(REFRESH_TOKEN_KEY, 'refresh.token');
  });

  it('retrieves the user id and each token independently', async () => {
    await saveTokens(SESSION);

    await expect(getUserId()).resolves.toBe(7);
    await expect(getAccessToken()).resolves.toBe('access.token');
    await expect(getRefreshToken()).resolves.toBe('refresh.token');
  });

  it('returns null for values that were never stored', async () => {
    await expect(getUserId()).resolves.toBeNull();
    await expect(getAccessToken()).resolves.toBeNull();
    await expect(getRefreshToken()).resolves.toBeNull();
  });

  it('refuses to write a partial session', async () => {
    await expect(saveTokens({ ...SESSION, accessToken: '' })).rejects.toThrow();
    await expect(saveTokens({ ...SESSION, refreshToken: '   ' })).rejects.toThrow();
    expect(setItemAsync).not.toHaveBeenCalled();
  });

  it('refuses to write a session without a valid user id', async () => {
    await expect(saveTokens({ ...SESSION, userId: 0 })).rejects.toThrow();
    await expect(saveTokens({ ...SESSION, userId: Number.NaN })).rejects.toThrow();
    expect(setItemAsync).not.toHaveBeenCalled();
  });

  it('ignores a stored user id that is not a positive integer', async () => {
    store.set(USER_ID_KEY, 'not-a-number');

    await expect(getUserId()).resolves.toBeNull();
  });

  it('wipes the user id and both tokens on logout', async () => {
    await saveTokens(SESSION);

    await clearTokens();

    expect(deleteItemAsync).toHaveBeenCalledWith(USER_ID_KEY);
    expect(deleteItemAsync).toHaveBeenCalledWith(ACCESS_TOKEN_KEY);
    expect(deleteItemAsync).toHaveBeenCalledWith(REFRESH_TOKEN_KEY);
    await expect(getUserId()).resolves.toBeNull();
    await expect(getAccessToken()).resolves.toBeNull();
    await expect(getRefreshToken()).resolves.toBeNull();
  });
});
