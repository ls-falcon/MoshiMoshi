import { Contact, requestPermissionsAsync } from 'expo-contacts';

import {
  CONTACT_INDEX_TTL_MS,
  getCachedContactName,
  loadContactIndex,
  resetContactIndexForTests,
} from './contact-index';

describe('contact index (Spec 015)', () => {
  beforeEach(() => {
    resetContactIndexForTests();
    jest.clearAllMocks();
  });

  it('dedupes repeated numbers and keeps only real names in the map', async () => {
    (Contact.getAllDetails as jest.Mock).mockResolvedValue([
      {
        id: 'contact-1',
        fullName: 'Ana Torres',
        phones: [{ number: '+51988877777' }, { number: '+51988877777' }],
      },
      {
        id: 'contact-2',
        fullName: '',
        phones: [{ number: '(+51) 999-999-999' }],
      },
    ]);

    const index = await loadContactIndex();

    expect(index?.items).toHaveLength(2);
    expect(index?.names.get('+51988877777')).toBe('Ana Torres');
    // The nameless contact is importable but contributes no display name.
    expect(index?.names.has('+51999999999')).toBe(false);
    expect(getCachedContactName('+51988877777')).toBe('Ana Torres');
  });

  it('reuses the cache inside the TTL', async () => {
    (Contact.getAllDetails as jest.Mock).mockResolvedValue([]);

    await loadContactIndex();
    await loadContactIndex();

    expect(Contact.getAllDetails).toHaveBeenCalledTimes(1);
    expect(CONTACT_INDEX_TTL_MS).toBe(2 * 60_000);
  });

  it('returns null when the permission is denied and nothing is cached', async () => {
    (requestPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'denied' });

    await expect(loadContactIndex()).resolves.toBeNull();
  });
});
