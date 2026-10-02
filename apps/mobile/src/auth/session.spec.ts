import * as SecureStore from 'expo-secure-store';

import {
  ACCESS_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  clearSession,
  loadSession,
  saveSession,
} from './session';

jest.mock('expo-secure-store', () => ({
  setItemAsync: jest.fn(),
  getItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

const setItemAsync = SecureStore.setItemAsync as jest.Mock;
const getItemAsync = SecureStore.getItemAsync as jest.Mock;
const deleteItemAsync = SecureStore.deleteItemAsync as jest.Mock;

describe('session storage', () => {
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

  it('writes both tokens to secure storage (RF-22)', async () => {
    await saveSession({ accessToken: 'access', refreshToken: 'refresh' });

    expect(setItemAsync).toHaveBeenCalledWith(ACCESS_TOKEN_KEY, 'access');
    expect(setItemAsync).toHaveBeenCalledWith(REFRESH_TOKEN_KEY, 'refresh');
  });

  it('round-trips a saved session', async () => {
    await saveSession({ accessToken: 'access', refreshToken: 'refresh' });

    await expect(loadSession()).resolves.toEqual({
      accessToken: 'access',
      refreshToken: 'refresh',
    });
  });

  it('returns null when nothing was stored', async () => {
    await expect(loadSession()).resolves.toBeNull();
  });

  it('returns null when only one token is present', async () => {
    store.set(ACCESS_TOKEN_KEY, 'access');

    await expect(loadSession()).resolves.toBeNull();
  });

  it('refuses to store an empty token', async () => {
    await expect(saveSession({ accessToken: '', refreshToken: 'refresh' })).rejects.toThrow();
    await expect(saveSession({ accessToken: 'access', refreshToken: '' })).rejects.toThrow();
    expect(setItemAsync).not.toHaveBeenCalled();
  });

  it('deletes both tokens on clear', async () => {
    await saveSession({ accessToken: 'access', refreshToken: 'refresh' });

    await clearSession();

    expect(deleteItemAsync).toHaveBeenCalledWith(ACCESS_TOKEN_KEY);
    expect(deleteItemAsync).toHaveBeenCalledWith(REFRESH_TOKEN_KEY);
    await expect(loadSession()).resolves.toBeNull();
  });
});
