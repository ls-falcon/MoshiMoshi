import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Contact } from 'expo-contacts';

import type { PersonalListKind } from '@moshimoshi/shared';

import type {
  ContactNameUpdate,
  ListMutationResult,
  LocalPersonalListEntry,
  PersonalListStore,
} from '../../services/lists/personal-list-store';
import { BlacklistWhitelistScreen } from './BlacklistWhitelistScreen';
import { resetContactIndexForTests } from '../../services/lists/contact-index';

const ALLOW_ENTRY: LocalPersonalListEntry = {
  phoneNumber: '+51999999999',
  list: 'ALLOW',
  addedAt: new Date(2026, 9, 1, 12, 0, 0).toISOString(),
};

const BLOCK_ENTRY: LocalPersonalListEntry = {
  phoneNumber: '+51888888888',
  list: 'BLOCK',
  addedAt: new Date(2026, 9, 2, 12, 0, 0).toISOString(),
};

function fixture(allow: LocalPersonalListEntry[] = [], block: LocalPersonalListEntry[] = []) {
  const entries: Record<PersonalListKind, LocalPersonalListEntry[]> = { ALLOW: allow, BLOCK: block };

  const store = {
    // SQLite returns fresh row objects; a copy keeps `memo` on the row honest.
    list: jest.fn(async (kind: PersonalListKind) =>
      entries[kind].map((entry) => ({ ...entry })),
    ),
    add: jest.fn(async (kind: PersonalListKind, phoneNumber: string) => {
      entries[kind] = [
        { phoneNumber, list: kind, addedAt: new Date().toISOString() },
        ...entries[kind],
      ];
      return { ok: true, removedFrom: null } as ListMutationResult;
    }),
    update: jest.fn(async (): Promise<ListMutationResult> => ({ ok: true, removedFrom: null })),
    remove: jest.fn(async (kind: PersonalListKind, phoneNumber: string) => {
      entries[kind] = entries[kind].filter((entry) => entry.phoneNumber !== phoneNumber);
    }),
    applyDisplayNames: jest.fn(
      async (updates: readonly ContactNameUpdate[]) => {
        for (const update of updates) {
          for (const entry of entries[update.kind]) {
            if (entry.phoneNumber === update.phoneNumber) {
              if (update.displayName.length > 0) {
                entry.displayName = update.displayName;
              } else {
                delete entry.displayName;
              }
            }
          }
        }
      },
    ),
  } satisfies PersonalListStore;

  return { store, entries };
}

async function renderScreen(store: PersonalListStore, onBack = jest.fn()) {
  render(<BlacklistWhitelistScreen onBack={onBack} store={store} />);
  await waitFor(() => expect(screen.queryByTestId('lists-loading')).toBeNull());
  return { onBack };
}

describe('BlacklistWhitelistScreen (Spec 015 RF-1 through RF-7, RF-19 through RF-21)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (Contact.getAllDetails as jest.Mock).mockResolvedValue([]);
    resetContactIndexForTests();
  });

  it('shows both lists with counts and the date each entry was added (RF-2)', async () => {
    const { store } = fixture([ALLOW_ENTRY], [BLOCK_ENTRY]);

    await renderScreen(store);

    await waitFor(() => expect(screen.getByText('+51999999999')).toBeTruthy());
    expect(screen.getByText('Lista blanca (1)')).toBeTruthy();
    expect(screen.getByText('Lista negra (1)')).toBeTruthy();
    expect(screen.getByText(/Agregado el 1 oct 2026/)).toBeTruthy();
  });

  it('switches to the blacklist tab (RF-2)', async () => {
    const { store } = fixture([ALLOW_ENTRY], [BLOCK_ENTRY]);

    await renderScreen(store);

    await waitFor(() => expect(screen.getByText('+51999999999')).toBeTruthy());
    fireEvent.press(screen.getByTestId('lists-tab-BLOCK'));

    expect(screen.getByText('+51888888888')).toBeTruthy();
    expect(screen.queryByText('+51999999999')).toBeNull();
  });

  it('shows a Spanish empty state per list (RF-19, RF-21)', async () => {
    const { store } = fixture();

    await renderScreen(store);

    await waitFor(() =>
      expect(screen.getByText('No tienes números permitidos')).toBeTruthy(),
    );

    fireEvent.press(screen.getByTestId('lists-tab-BLOCK'));

    expect(screen.getByText('No tienes números bloqueados')).toBeTruthy();
  });

  it('shows a Spanish message when the lists cannot be read', async () => {
    const store = fixture().store;
    store.list.mockRejectedValue(new Error('database closed'));

    await renderScreen(store);

    await waitFor(() =>
      expect(screen.getByTestId('lists-error').props.children).toBe(
        'No pudimos cargar tus listas.',
      ),
    );
    expect(screen.getByTestId('lists-retry-button')).toBeTruthy();
  });

  it('offers the device contact numbers from the class-based contacts API', async () => {
    (Contact.getAllDetails as jest.Mock).mockResolvedValueOnce([
      {
        id: 'contact-1',
        fullName: 'Ana Torres',
        phones: [{ id: 'phone-1', number: '+51988887777' }],
      },
    ]);
    const { store } = fixture();

    await renderScreen(store);
    fireEvent.press(screen.getByTestId('lists-import-button'));

    await waitFor(() => expect(screen.getByText('Ana Torres')).toBeTruthy());
    expect(screen.getByText('+51988887777')).toBeTruthy();
  });

  it('keeps the contact import available on both tabs (RF-8)', async () => {
    const { store } = fixture();

    await renderScreen(store);
    expect(screen.getByTestId('lists-import-button')).toBeTruthy();

    fireEvent.press(screen.getByTestId('lists-tab-BLOCK'));

    expect(screen.getByTestId('lists-import-button')).toBeTruthy();
  });

  it('imports contacts into the blacklist when that tab is selected (RF-8)', async () => {
    (Contact.getAllDetails as jest.Mock).mockResolvedValueOnce([
      {
        id: 'contact-1',
        fullName: 'Ana Torres',
        phones: [{ id: 'phone-1', number: '+51988887777' }],
      },
    ]);
    const { store } = fixture();

    await renderScreen(store);
    fireEvent.press(screen.getByTestId('lists-tab-BLOCK'));
    fireEvent.press(screen.getByTestId('lists-import-button'));

    await waitFor(() => expect(screen.getByText('Ana Torres')).toBeTruthy());
    expect(screen.getByText('Importar a la lista negra')).toBeTruthy();

    fireEvent.press(screen.getByText('Ana Torres'));
    fireEvent.press(screen.getByText('Añadir seleccionados'));

    await waitFor(() =>
      expect(store.add).toHaveBeenCalledWith('BLOCK', '+51988887777'),
    );
  });

  it('filters the import list by name and by number (Spec 015)', async () => {
    (Contact.getAllDetails as jest.Mock).mockResolvedValue([
      {
        id: 'contact-1',
        fullName: 'José Pérez',
        phones: [{ id: 'p1', number: '+51911111111' }],
      },
      {
        id: 'contact-2',
        fullName: 'Ana Torres',
        phones: [{ id: 'p2', number: '+51922222222' }],
      },
    ]);
    const { store } = fixture();

    await renderScreen(store);
    fireEvent.press(screen.getByTestId('lists-import-button'));
    await waitFor(() => expect(screen.getByText('José Pérez')).toBeTruthy());

    fireEvent.changeText(screen.getByTestId('lists-import-search'), 'jose');
    expect(screen.getByText('José Pérez')).toBeTruthy();
    expect(screen.queryByText('Ana Torres')).toBeNull();

    fireEvent.changeText(screen.getByTestId('lists-import-search'), '9222');
    expect(screen.getByText('Ana Torres')).toBeTruthy();
    expect(screen.queryByText('José Pérez')).toBeNull();
  });

  it('fills and overwrites stored names from the agenda after painting (Spec 015)', async () => {
    (Contact.getAllDetails as jest.Mock).mockResolvedValue([
      {
        id: 'contact-1',
        fullName: 'Ana Torres',
        phones: [{ id: 'p1', number: '+51999999999' }],
      },
    ]);
    const { store } = fixture([
      { ...ALLOW_ENTRY, displayName: 'Nombre viejo' },
    ]);

    await renderScreen(store);

    await waitFor(() =>
      expect(store.applyDisplayNames).toHaveBeenCalledWith([
        {
          kind: 'ALLOW',
          phoneNumber: '+51999999999',
          displayName: 'Ana Torres',
        },
      ]),
    );
  });

  it('names a manually added number without reloading the app (Spec 015)', async () => {
    (Contact.getAllDetails as jest.Mock).mockResolvedValue([
      {
        id: 'contact-1',
        fullName: 'Ana Torres',
        phones: [{ id: 'p1', number: '+51999999999' }],
      },
    ]);
    const { store } = fixture();

    await renderScreen(store);
    fireEvent.press(screen.getByTestId('lists-add-button'));
    fireEvent.changeText(screen.getByTestId('list-number-input'), '+51999999999');
    fireEvent.press(screen.getByTestId('list-save-button'));

    await waitFor(() => expect(screen.getByText('Ana Torres')).toBeTruthy());
    expect(store.applyDisplayNames).toHaveBeenCalledWith([
      { kind: 'ALLOW', phoneNumber: '+51999999999', displayName: 'Ana Torres' },
    ]);
  });

  it('normalizes the input before storing it (RF-1)', async () => {
    const { store } = fixture();

    await renderScreen(store);
    fireEvent.press(screen.getByTestId('lists-add-button'));
    fireEvent.changeText(screen.getByTestId('list-number-input'), '(+51) 999-999-999');
    fireEvent.press(screen.getByTestId('list-save-button'));

    await waitFor(() =>
      expect(store.add).toHaveBeenCalledWith('ALLOW', '+51999999999'),
    );
    expect(store.add).toHaveBeenCalledTimes(1);
  });

  it('rejects an invalid number in Spanish and stores nothing (RF-5)', async () => {
    const { store } = fixture();

    await renderScreen(store);
    fireEvent.press(screen.getByTestId('lists-add-button'));
    fireEvent.changeText(screen.getByTestId('list-number-input'), 'no es un número');
    fireEvent.press(screen.getByTestId('list-save-button'));

    await waitFor(() =>
      expect(screen.getByTestId('list-form-error').props.children).toBe(
        'Ingresa un número de teléfono válido.',
      ),
    );
    expect(store.add).not.toHaveBeenCalled();
  });

  it('reports a duplicate in Spanish and keeps the modal open (RF-6)', async () => {
    const { store } = fixture();
    store.add.mockResolvedValue({ ok: false, reason: 'DUPLICATE' });

    await renderScreen(store);
    fireEvent.press(screen.getByTestId('lists-add-button'));
    fireEvent.changeText(screen.getByTestId('list-number-input'), '+51999999999');
    fireEvent.press(screen.getByTestId('list-save-button'));

    await waitFor(() =>
      expect(screen.getByTestId('list-form-error').props.children).toBe(
        'Ese número ya está en esta lista.',
      ),
    );
    expect(screen.getByTestId('list-number-input')).toBeTruthy();
  });

  it('reports the cap in Spanish when the list is full (RF-1)', async () => {
    const { store } = fixture();
    store.add.mockResolvedValue({ ok: false, reason: 'LIST_FULL' });

    await renderScreen(store);
    fireEvent.press(screen.getByTestId('lists-add-button'));
    fireEvent.changeText(screen.getByTestId('list-number-input'), '+51999999999');
    fireEvent.press(screen.getByTestId('list-save-button'));

    await waitFor(() =>
      expect(screen.getByTestId('list-form-error').props.children).toContain('1000'),
    );
  });

  it('names the list an entry left when it moves (RF-7)', async () => {
    const { store } = fixture([], [BLOCK_ENTRY]);
    store.add.mockResolvedValue({ ok: true, removedFrom: 'BLOCK' });

    await renderScreen(store);
    fireEvent.press(screen.getByTestId('lists-add-button'));
    fireEvent.changeText(screen.getByTestId('list-number-input'), '+51888888888');
    fireEvent.press(screen.getByTestId('list-save-button'));

    await waitFor(() =>
      expect(screen.getByTestId('lists-notice').props.children).toBe(
        'Se movió desde la lista negra.',
      ),
    );
  });

  it('adds to the list selected in the tab', async () => {
    const { store } = fixture();

    await renderScreen(store);
    await waitFor(() => expect(store.list).toHaveBeenCalled());
    fireEvent.press(screen.getByTestId('lists-tab-BLOCK'));
    fireEvent.press(screen.getByTestId('lists-add-button'));
    fireEvent.changeText(screen.getByTestId('list-number-input'), '+51999999999');
    fireEvent.press(screen.getByTestId('list-save-button'));

    await waitFor(() =>
      expect(store.add).toHaveBeenCalledWith('BLOCK', '+51999999999'),
    );
  });

  it('edits an entry and keeps the old number as the lookup key (RF-3)', async () => {
    const { store } = fixture([ALLOW_ENTRY]);

    await renderScreen(store);
    await waitFor(() => expect(screen.getByText('+51999999999')).toBeTruthy());
    fireEvent.press(screen.getByTestId('list-edit-+51999999999'));

    expect(screen.getByTestId('list-number-input').props.value).toBe('+51999999999');
    fireEvent.changeText(screen.getByTestId('list-number-input'), '+51777777777');
    fireEvent.press(screen.getByTestId('list-save-button'));

    await waitFor(() =>
      expect(store.update).toHaveBeenCalledWith(
        'ALLOW',
        '+51999999999',
        '+51777777777',
      ),
    );
  });

  it('deletes an entry from the active list (RF-4)', async () => {
    const { store } = fixture([ALLOW_ENTRY]);

    await renderScreen(store);
    await waitFor(() => expect(screen.getByText('+51999999999')).toBeTruthy());
    fireEvent.press(screen.getByTestId('list-delete-+51999999999'));

    await waitFor(() =>
      expect(store.remove).toHaveBeenCalledWith('ALLOW', '+51999999999'),
    );
    await waitFor(() => expect(screen.getByText('No tienes números permitidos')).toBeTruthy());
  });

  it('returns to the configuration hub (RF-21)', async () => {
    const { store } = fixture();

    const { onBack } = await renderScreen(store);
    fireEvent.press(screen.getByTestId('blacklist-whitelist-back-button'));

    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
