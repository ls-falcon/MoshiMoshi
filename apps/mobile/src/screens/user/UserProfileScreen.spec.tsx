import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { UserProfile } from '@moshimoshi/shared';

import { updateUserProfile } from '../../api/user';
import { UserProfileScreen } from './UserProfileScreen';

jest.mock('../../api/user', () => ({ updateUserProfile: jest.fn() }));

jest.mock('../../api/auth', () => ({
  extractApiErrorMessage: (error: unknown, fallback: string) => {
    const message = (error as { response?: { data?: { message?: unknown } } } | null)?.response?.data
      ?.message;
    return typeof message === 'string' && message.length > 0 ? message : fallback;
  },
}));

const updateMock = updateUserProfile as jest.MockedFunction<typeof updateUserProfile>;

const TOKEN = 'access-token';
const VIRTUAL_NUMBER = '+18005550100';

function profile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    userId: 1,
    email: 'ana@example.com',
    firstName: 'Ana',
    lastName: 'Quispe',
    telnyxNumber: VIRTUAL_NUMBER,
    ...overrides,
  };
}

describe('UserProfileScreen (Spec 011 RF-5 to RF-9)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shows the assigned virtual number (read-only)', () => {
    render(<UserProfileScreen telnyxNumber={VIRTUAL_NUMBER} />);

    expect(screen.getByTestId('profile-virtual-number').props.children).toBe(VIRTUAL_NUMBER);
  });

  it('prefills the stored first and last name (RF-5)', () => {
    render(<UserProfileScreen firstName="Ana" lastName="Quispe" />);

    expect(screen.getByTestId('profile-name-input').props.value).toBe('Ana');
    expect(screen.getByTestId('profile-lastname-input').props.value).toBe('Quispe');
  });

  it('keeps the fields in step when the stored profile changes after mount (RF-5)', () => {
    const { rerender } = render(<UserProfileScreen firstName="Ana" lastName="Quispe" />);

    rerender(<UserProfileScreen firstName="María" lastName="Rojas" />);

    expect(screen.getByTestId('profile-name-input').props.value).toBe('María');
    expect(screen.getByTestId('profile-lastname-input').props.value).toBe('Rojas');
  });

  it('saves the trimmed names and reports the stored profile (RF-5, RF-6)', async () => {
    const stored = profile({ firstName: 'Ana', lastName: 'Quispe' });
    updateMock.mockResolvedValue(stored);
    const onProfileUpdated = jest.fn();
    render(
      <UserProfileScreen
        accessToken={TOKEN}
        firstName="  Ana  "
        lastName="  Quispe  "
        onProfileUpdated={onProfileUpdated}
      />,
    );

    fireEvent.press(screen.getByTestId('profile-save-button'));

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock).toHaveBeenCalledWith(TOKEN, { firstName: 'Ana', lastName: 'Quispe' });
    expect(onProfileUpdated).toHaveBeenCalledWith(stored);
  });

  it('confirms the save with a Spanish label (RF-6)', async () => {
    updateMock.mockResolvedValue(profile());
    render(<UserProfileScreen accessToken={TOKEN} firstName="Ana" lastName="Quispe" />);

    fireEvent.press(screen.getByTestId('profile-save-button'));

    await waitFor(() => expect(screen.getByText('Cambios guardados')).toBeTruthy());
  });

  it('refuses an empty name without calling the API (RF-10)', () => {
    render(<UserProfileScreen accessToken={TOKEN} firstName="Ana" lastName="Quispe" />);

    fireEvent.changeText(screen.getByTestId('profile-name-input'), '   ');
    fireEvent.press(screen.getByTestId('profile-save-button'));

    expect(screen.getByTestId('profile-save-error').props.children).toBe(
      'El nombre y los apellidos son requeridos',
    );
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('refuses a name longer than 50 characters without calling the API (RF-10)', () => {
    render(<UserProfileScreen accessToken={TOKEN} firstName="Ana" lastName="Quispe" />);

    fireEvent.changeText(screen.getByTestId('profile-lastname-input'), 'a'.repeat(51));
    fireEvent.press(screen.getByTestId('profile-save-button'));

    expect(screen.getByTestId('profile-save-error').props.children).toBe(
      'El nombre y los apellidos no pueden tener más de 50 caracteres',
    );
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('surfaces the API Spanish message when the save fails (RF-6)', async () => {
    updateMock.mockRejectedValue({
      response: { data: { message: 'El nombre es requerido' } },
    });
    render(<UserProfileScreen accessToken={TOKEN} firstName="Ana" lastName="Quispe" />);

    fireEvent.press(screen.getByTestId('profile-save-button'));

    await waitFor(() =>
      expect(screen.getByTestId('profile-save-error').props.children).toBe(
        'El nombre es requerido',
      ),
    );
  });

  it('falls back to a Spanish message when the request rejects without one', async () => {
    updateMock.mockRejectedValue(new Error('network down'));
    render(<UserProfileScreen accessToken={TOKEN} firstName="Ana" lastName="Quispe" />);

    fireEvent.press(screen.getByTestId('profile-save-button'));

    await waitFor(() =>
      expect(screen.getByTestId('profile-save-error').props.children).toBe(
        'No pudimos guardar tus cambios. Inténtalo de nuevo.',
      ),
    );
  });

  it('does not call the API when there is no access token', () => {
    render(<UserProfileScreen firstName="Ana" lastName="Quispe" />);

    fireEvent.press(screen.getByTestId('profile-save-button'));

    expect(updateMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('profile-save-error').props.children).toBe(
      'No pudimos guardar tus cambios. Inténtalo de nuevo.',
    );
  });

  it('shows a spinner while the save is in flight (RF-6)', async () => {
    let resolveRequest: (value: UserProfile) => void = () => {};
    updateMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
    );
    render(<UserProfileScreen accessToken={TOKEN} firstName="Ana" lastName="Quispe" />);

    fireEvent.press(screen.getByTestId('profile-save-button'));

    expect(screen.getByTestId('profile-save-spinner')).toBeTruthy();

    await act(async () => {
      resolveRequest(profile());
    });

    expect(screen.queryByTestId('profile-save-spinner')).toBeNull();
  });
});

describe('UserProfileScreen sign-out (Spec 013)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shows a sign-out control (RF-1)', () => {
    render(<UserProfileScreen firstName="Ana" lastName="Quispe" />);

    expect(screen.getByTestId('profile-signout-button')).toBeTruthy();
  });

  it('opens a confirmation dialog when the control is activated (RF-2)', () => {
    render(<UserProfileScreen firstName="Ana" lastName="Quispe" />);

    fireEvent.press(screen.getByTestId('profile-signout-button'));

    expect(screen.getByTestId('signout-dialog')).toBeTruthy();
    expect(screen.getByTestId('signout-confirm')).toBeTruthy();
    expect(screen.getByTestId('signout-cancel')).toBeTruthy();
  });

  it('dismisses the dialog and changes nothing on cancel (RF-3)', () => {
    const onSignOut = jest.fn();
    render(<UserProfileScreen firstName="Ana" lastName="Quispe" onSignOut={onSignOut} />);

    fireEvent.press(screen.getByTestId('profile-signout-button'));
    fireEvent.press(screen.getByTestId('signout-cancel'));

    expect(screen.queryByTestId('signout-dialog')).toBeNull();
    expect(onSignOut).not.toHaveBeenCalled();
    expect(screen.getByTestId('profile-name-input').props.value).toBe('Ana');
  });

  it('calls onSignOut exactly once when the confirmation is accepted (RF-8)', () => {
    const onSignOut = jest.fn();
    render(<UserProfileScreen firstName="Ana" lastName="Quispe" onSignOut={onSignOut} />);

    fireEvent.press(screen.getByTestId('profile-signout-button'));
    fireEvent.press(screen.getByTestId('signout-confirm'));
    fireEvent.press(screen.getByTestId('signout-confirm'));

    expect(onSignOut).toHaveBeenCalledTimes(1);
  });
});
