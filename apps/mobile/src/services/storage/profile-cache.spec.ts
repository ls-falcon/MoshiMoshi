import * as SecureStore from 'expo-secure-store';

import {
  clearCachedProfile,
  loadCachedProfile,
  profileCacheKey,
  saveCachedProfile,
} from './profile-cache';

jest.mock('expo-secure-store', () => ({
  setItemAsync: jest.fn(),
  getItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

const setItemAsync = SecureStore.setItemAsync as jest.Mock;
const getItemAsync = SecureStore.getItemAsync as jest.Mock;
const deleteItemAsync = SecureStore.deleteItemAsync as jest.Mock;

const PROFILE = {
  userId: 7,
  email: 'maria@example.com',
  firstName: 'María',
  lastName: 'Quispe',
  telnyxNumber: '+18005550100',
};

describe('profile cache', () => {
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

  it('persists the profile as JSON under the owner-keyed cache key', async () => {
    await saveCachedProfile(PROFILE);

    expect(setItemAsync).toHaveBeenCalledWith(profileCacheKey(7), JSON.stringify(PROFILE));
  });

  it('round-trips the stored profile', async () => {
    await saveCachedProfile(PROFILE);

    await expect(loadCachedProfile(7)).resolves.toEqual(PROFILE);
  });

  it('returns null when nothing was ever cached for the user', async () => {
    await expect(loadCachedProfile(7)).resolves.toBeNull();
  });

  it('does not read another account\'s cache', async () => {
    await saveCachedProfile(PROFILE);

    await expect(loadCachedProfile(99)).resolves.toBeNull();
  });

  it('returns null rather than throwing on a corrupt blob', async () => {
    store.set(profileCacheKey(7), '{not json');

    await expect(loadCachedProfile(7)).resolves.toBeNull();
  });

  it('rejects a blob whose owner does not match the requested user', async () => {
    store.set(profileCacheKey(7), JSON.stringify({ ...PROFILE, userId: 99 }));

    await expect(loadCachedProfile(7)).resolves.toBeNull();
  });

  it('rejects a blob that does not match the profile shape', async () => {
    store.set(profileCacheKey(7), JSON.stringify({ userId: 7, email: 'maria@example.com' }));

    await expect(loadCachedProfile(7)).resolves.toBeNull();
  });

  it('accepts a null number, which means none is assigned yet', async () => {
    const unassigned = {
      userId: 7,
      email: 'maria@example.com',
      firstName: 'María',
      lastName: 'Quispe',
      telnyxNumber: null,
    };

    await saveCachedProfile(unassigned);

    await expect(loadCachedProfile(7)).resolves.toEqual(unassigned);
  });

  it('forgets only the requested user\'s cached profile', async () => {
    await saveCachedProfile(PROFILE);

    await clearCachedProfile(7);

    expect(deleteItemAsync).toHaveBeenCalledWith(profileCacheKey(7));
    await expect(loadCachedProfile(7)).resolves.toBeNull();
  });
});
