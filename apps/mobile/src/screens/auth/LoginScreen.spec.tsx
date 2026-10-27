import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { loginAccount } from '../../api/auth';
import { saveTokens } from '../../services/storage/token-storage';
import { LoginScreen } from './LoginScreen';

jest.mock('../../api/auth', () => ({
  loginAccount: jest.fn(),
  extractApiStatus: (error: unknown) =>
    (error as { response?: { status?: unknown } } | null)?.response?.status ?? null,
  extractApiErrorMessage: (error: unknown, fallback: string) => {
    const message = (error as { response?: { data?: { message?: unknown } } } | null)?.response?.data
      ?.message;
    return typeof message === 'string' && message.length > 0 ? message : fallback;
  },
}));

jest.mock('../../services/storage/token-storage', () => ({ saveTokens: jest.fn() }));

const loginAccountMock = loginAccount as jest.MockedFunction<typeof loginAccount>;
const saveTokensMock = saveTokens as jest.MockedFunction<typeof saveTokens>;

const EMAIL = 'user@example.com';
const PASSWORD = 'correct horse battery';
const SESSION = { userId: 7, accessToken: 'access.token', refreshToken: 'a'.repeat(64) };
const LOCKOUT =
  'Tu cuenta está bloqueada temporalmente por demasiados intentos fallidos. Inténtalo de nuevo en 15 minutos.';

function renderScreen() {
  const onLoggedIn = jest.fn();
  const onGoToRegister = jest.fn();
  render(<LoginScreen onLoggedIn={onLoggedIn} onGoToRegister={onGoToRegister} />);
  return { onLoggedIn, onGoToRegister };
}

function fillValidForm() {
  fireEvent.changeText(screen.getByTestId('login-email-input'), EMAIL);
  fireEvent.changeText(screen.getByTestId('login-password-input'), PASSWORD);
}

describe('LoginScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    saveTokensMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('renders the email and password inputs with the password hidden (RF-15)', () => {
    renderScreen();

    expect(screen.getByTestId('login-email-input')).toBeTruthy();
    expect(screen.getByTestId('login-password-input').props.secureTextEntry).toBe(true);
  });

  it('toggles password visibility (RF-15)', () => {
    renderScreen();

    fireEvent.press(screen.getByTestId('login-password-toggle'));
    expect(screen.getByTestId('login-password-input').props.secureTextEntry).toBe(false);

    fireEvent.press(screen.getByTestId('login-password-toggle'));
    expect(screen.getByTestId('login-password-input').props.secureTextEntry).toBe(true);
  });

  it('shows the Spanish required-field errors and does not call the API (RF-15, RF-21)', () => {
    renderScreen();

    fireEvent.press(screen.getByTestId('login-submit-button'));

    expect(screen.getByTestId('login-email-error').props.children).toBe(
      'El correo electrónico es requerido',
    );
    expect(screen.getByTestId('login-password-error').props.children).toBe(
      'La contraseña es requerida',
    );
    expect(loginAccountMock).not.toHaveBeenCalled();
  });

  it('rejects a malformed email before submitting (RF-15)', () => {
    renderScreen();

    fireEvent.changeText(screen.getByTestId('login-email-input'), 'not-an-email');
    fireEvent.changeText(screen.getByTestId('login-password-input'), PASSWORD);
    fireEvent.press(screen.getByTestId('login-submit-button'));

    expect(screen.getByTestId('login-email-error').props.children).toBe(
      'El correo electrónico debe tener un formato válido',
    );
    expect(loginAccountMock).not.toHaveBeenCalled();
  });

  it('stores the session and navigates to the dashboard on success (RF-17, RF-22)', async () => {
    loginAccountMock.mockResolvedValue({
      statusCode: 200,
      data: SESSION,
      message: 'Inicio de sesión exitoso.',
    });
    const { onLoggedIn } = renderScreen();

    fillValidForm();
    fireEvent.press(screen.getByTestId('login-submit-button'));

    await waitFor(() => expect(onLoggedIn).toHaveBeenCalledWith(SESSION));
    expect(loginAccountMock).toHaveBeenCalledWith({ email: EMAIL, password: PASSWORD });
    expect(saveTokensMock).toHaveBeenCalledWith(SESSION);
  });

  it('shows the API Spanish message on invalid credentials and stores nothing (RF-8, RF-21)', async () => {
    loginAccountMock.mockRejectedValue({
      response: { status: 401, data: { message: 'Las credenciales son incorrectas.' } },
    });
    const { onLoggedIn } = renderScreen();

    fillValidForm();
    fireEvent.press(screen.getByTestId('login-submit-button'));

    await waitFor(() =>
      expect(screen.getByTestId('login-error').props.children).toBe(
        'Las credenciales son incorrectas.',
      ),
    );
    expect(saveTokensMock).not.toHaveBeenCalled();
    expect(onLoggedIn).not.toHaveBeenCalled();
  });

  it('renders an active Spanish lockout countdown on 429 (RF-16)', async () => {
    loginAccountMock.mockRejectedValue({
      response: { status: 429, data: { message: LOCKOUT } },
    });
    const { onLoggedIn } = renderScreen();

    fillValidForm();
    fireEvent.press(screen.getByTestId('login-submit-button'));

    await waitFor(() =>
      expect(screen.getByTestId('login-lockout').props.children).toBe(
        'Demasiados intentos fallidos. Podrás intentarlo de nuevo en 15:00.',
      ),
    );

    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('login-lockout').props.children).toBe(
      'Demasiados intentos fallidos. Podrás intentarlo de nuevo en 14:59.',
    );

    // The button stays disabled while the lock is live.
    fireEvent.press(screen.getByTestId('login-submit-button'));
    expect(loginAccountMock).toHaveBeenCalledTimes(1);
    expect(onLoggedIn).not.toHaveBeenCalled();
  });

  it('shows a spinner while the request is in flight (RF-15)', async () => {
    let resolveRequest: (value: Awaited<ReturnType<typeof loginAccount>>) => void = () => {};
    loginAccountMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
    );
    renderScreen();

    fillValidForm();
    fireEvent.press(screen.getByTestId('login-submit-button'));

    expect(screen.getByTestId('login-submit-spinner')).toBeTruthy();

    await act(async () => {
      resolveRequest({ statusCode: 200, data: SESSION, message: 'ok' });
    });

    expect(screen.queryByTestId('login-submit-spinner')).toBeNull();
  });

  it('navigates to registration when the user has no account (RF-15)', () => {
    const { onGoToRegister } = renderScreen();

    fireEvent.press(screen.getByTestId('login-goto-register'));

    expect(onGoToRegister).toHaveBeenCalledTimes(1);
  });
});
