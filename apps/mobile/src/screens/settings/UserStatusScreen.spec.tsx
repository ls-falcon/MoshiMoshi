import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { saveProfile } from '../../api/profile';
import type { SqliteExecutor } from '../../services/database/database';
import { readLocalProfile } from '../../services/profile/local-profile';
import { UserStatusScreen } from './UserStatusScreen';

jest.mock('../../api/profile', () => ({ saveProfile: jest.fn() }));

const saveProfileMock = saveProfile as jest.MockedFunction<typeof saveProfile>;
const TOKEN = 'access-token';

/** One-row double of `LOCAL_AVAILABILITY_PROFILE`. */
function fakeDb(initial: { profile: string; synced_at: string | null } | null = null) {
  let row = initial;

  const db: SqliteExecutor = {
    execAsync: async () => undefined,
    withTransactionAsync: async (fn: () => Promise<void>) => {
      await fn();
    },
    runAsync: async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith('DELETE')) {
        row = null;
        return;
      }
      if (sql.startsWith('INSERT')) {
        row = { profile: params[0] as string, synced_at: params[1] as string | null };
        return;
      }
      if (sql.startsWith('UPDATE') && row !== null) {
        row.synced_at = params[0] as string;
      }
    },
    getAllAsync: async <T,>() => (row === null ? [] : [row as T]),
  };

  return { db, row: () => row };
}

describe('UserStatusScreen (Spec 022)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    saveProfileMock.mockImplementation(async (_token, profile) => profile);
  });

  it('shows the three profiles with their consequences (RF-1, RF-17)', async () => {
    render(<UserStatusScreen accessToken={TOKEN} db={fakeDb().db} />);

    await waitFor(() => expect(screen.getByText('Disponible')).toBeTruthy());
    expect(screen.getByText('Ocupado')).toBeTruthy();
    expect(screen.getByText('Estricto')).toBeTruthy();
    expect(screen.getAllByText(/buzón/).length).toBeGreaterThan(0);
  });

  it('starts from the profile stored on the device (RF-10)', async () => {
    const { db } = fakeDb({ profile: 'STRICT', synced_at: '2026-10-30T10:00:00.000Z' });

    render(<UserStatusScreen accessToken={TOKEN} db={db} />);

    await waitFor(() =>
      expect(screen.getByTestId('user-status-strict').props.accessibilityState).toMatchObject({
        selected: true,
      }),
    );
  });

  it('persists locally and mirrors the selection (RF-12, RF-13)', async () => {
    const { db, row } = fakeDb();

    render(<UserStatusScreen accessToken={TOKEN} db={db} />);
    await waitFor(() => expect(screen.getByTestId('user-status-busy')).toBeTruthy());

    fireEvent.press(screen.getByTestId('user-status-busy'));

    await waitFor(() => expect(saveProfileMock).toHaveBeenCalledWith(TOKEN, 'BUSY'));
    expect(row()?.profile).toBe('BUSY');
    expect(row()?.synced_at).not.toBeNull();
  });

  it('keeps the local profile and says so when the mirror fails (RF-13)', async () => {
    saveProfileMock.mockRejectedValue(new Error('offline'));
    const { db, row } = fakeDb();

    render(<UserStatusScreen accessToken={TOKEN} db={db} />);
    await waitFor(() => expect(screen.getByTestId('user-status-strict')).toBeTruthy());

    fireEvent.press(screen.getByTestId('user-status-strict'));

    await waitFor(() => expect(screen.getByTestId('user-status-error')).toBeTruthy());
    expect(row()?.profile).toBe('STRICT');
    expect(row()?.synced_at).toBeNull();
    await expect(readLocalProfile(db)).resolves.toMatchObject({ profile: 'STRICT' });
  });
});
