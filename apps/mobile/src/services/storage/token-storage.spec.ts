import * as SecureStore from 'expo-secure-store';

import {
  ACCESS_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  clearTokens,
  getAccessToken,
  getRefreshToken,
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

describe('token storage (RF-22)', () => {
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

  it('persists both tokens to hardware-backed SecureStore', async () => {
    await saveTokens({ accessToken: 'access.token', refreshToken: 'refresh.token' });

    expect(setItemAsync).toHaveBeenCalledWith(ACCESS_TOKEN_KEY, 'access.token');
    expect(setItemAsync).toHaveBeenCalledWith(REFRESH_TOKEN_KEY, 'refresh.token');
  });

  it('retrieves each token independently', async () => {
    await saveTokens({ accessToken: 'access.token', refreshToken: 'refresh.token' });

    await expect(getAccessToken()).resolves.toBe('access.token');
    await expect(getRefreshToken()).resolves.toBe('refresh.token');
  });

  it('returns null for a token that was never stored', async () => {
    await expect(getAccessToken()).resolves.toBeNull();
    await expect(getRefreshToken()).resolves.toBeNull();
  });

  it('refuses to write a partial session', async () => {
    await expect(saveTokens({ accessToken: '', refreshToken: 'refresh.token' })).rejects.toThrow();
    await expect(saveTokens({ accessToken: 'access.token', refreshToken: '   ' })).rejects.toThrow();
    expect(setItemAsync).not.toHaveBeenCalled();
  });

  it('wipes both tokens on logout', async () => {
    await saveTokens({ accessToken: 'access.token', refreshToken: 'refresh.token' });

    await clearTokens();

    expect(deleteItemAsync).toHaveBeenCalledWith(ACCESS_TOKEN_KEY);
    expect(deleteItemAsync).toHaveBeenCalledWith(REFRESH_TOKEN_KEY);
    await expect(getAccessToken()).resolves.toBeNull();
    await expect(getRefreshToken()).resolves.toBeNull();
  });
});
