import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { registerAccount } from '../../api/auth';
import { RegisterScreen } from './RegisterScreen';
import { saveSession } from '../../auth/session';

jest.mock('../../auth/session', () => ({ saveSession: jest.fn() }));

jest.mock('../../api/auth', () => ({
  registerAccount: jest.fn(),
  extractApiErrorMessage: (error: unknown, fallback: string) => {
    const message = (error as { response?: { data?: { message?: unknown } } } | null)?.response?.data
      ?.message;
    return typeof message === 'string' && message.length > 0 ? message : fallback;
  },
}));

const registerAccountMock = registerAccount as jest.MockedFunction<typeof registerAccount>;
const saveSessionMock = saveSession as jest.MockedFunction<typeof saveSession>;

/** What the server returns for a successful registration since 2026-10-05. */
function sessionResponse() {
  return {
    statusCode: 201,
    data: {
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      user: {
        userId: 1,
        email: VALID_EMAIL,
        firstName: VALID_FIRST_NAME,
        lastName: VALID_LAST_NAME,
        telnyxNumber: '+18005550100',
        isVerified: true as const,
      },
    },
    message: 'Tu cuenta fue creada correctamente.',
  };
}

const VALID_EMAIL = 'user@example.com';
const VALID_FIRST_NAME = 'Ana';
const VALID_LAST_NAME = 'Quispe';
const VALID_PASSWORD = 'supersecret';
const VALID_PHONE = '999999999';
const NORMALIZED_PE_PHONE = '+51999999999';

function renderScreen() {
  const onRegistered = jest.fn();
  render(<RegisterScreen onRegistered={onRegistered} />);
  return { onRegistered };
}

function fillValidForm() {
  fireEvent.changeText(screen.getByTestId('register-firstname-input'), VALID_FIRST_NAME);
  fireEvent.changeText(screen.getByTestId('register-lastname-input'), VALID_LAST_NAME);
  fireEvent.changeText(screen.getByTestId('register-email-input'), VALID_EMAIL);
  fireEvent.changeText(screen.getByTestId('register-password-input'), VALID_PASSWORD);
  fireEvent.changeText(screen.getByTestId('register-phone-input'), VALID_PHONE);
}

describe('RegisterScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('defaults to PE and shows its calling-code prefix (RF-20)', () => {
    renderScreen();

    expect(screen.getByTestId('register-country-trigger')).toBeTruthy();
    expect(screen.getByText('Perú')).toBeTruthy();
    expect(screen.getByText('+51')).toBeTruthy();
  });

  it('never promises an SMS code, since none is sent (RF-20)', () => {
    renderScreen();

    // The screen shipped copy promising "un código de verificación por SMS"
    // after SMS verification was removed. No test asserted the subtitle, so the
    // lie survived; this pins the wording that is actually true.
    expect(screen.queryByText(/SMS/i)).toBeNull();
    expect(screen.getByText(/número virtual/i)).toBeTruthy();
  });

  it('shows the Spanish required-field errors and does not call the API (RF-20, RF-26)', () => {
    renderScreen();

    fireEvent.press(screen.getByTestId('register-submit-button'));

    expect(screen.getByTestId('register-firstname-error').props.children).toBe(
      'El nombre es requerido',
    );
    expect(screen.getByTestId('register-lastname-error').props.children).toBe(
      'Los apellidos son requeridos',
    );
    expect(screen.getByTestId('register-email-error').props.children).toBe(
      'El correo electrónico es requerido',
    );
    expect(screen.getByTestId('register-password-error').props.children).toBe(
      'La contraseña es requerida',
    );
    expect(screen.getByTestId('register-phone-error').props.children).toBe(
      'El número telefónico es requerido',
    );
    expect(registerAccountMock).not.toHaveBeenCalled();
  });

  it('rejects a malformed email before submitting (RF-20)', () => {
    renderScreen();

    fireEvent.changeText(screen.getByTestId('register-email-input'), 'not-an-email');
    fireEvent.changeText(screen.getByTestId('register-password-input'), VALID_PASSWORD);
    fireEvent.changeText(screen.getByTestId('register-phone-input'), VALID_PHONE);
    fireEvent.press(screen.getByTestId('register-submit-button'));

    expect(screen.getByTestId('register-email-error').props.children).toBe(
      'El correo electrónico debe tener un formato válido',
    );
    expect(registerAccountMock).not.toHaveBeenCalled();
  });

  it('submits the E.164 number, persists the session, and reports it', async () => {
    registerAccountMock.mockResolvedValue(sessionResponse());
    saveSessionMock.mockResolvedValue(undefined);
    const { onRegistered } = renderScreen();

    fillValidForm();
    fireEvent.press(screen.getByTestId('register-submit-button'));

    await waitFor(() => expect(onRegistered).toHaveBeenCalled());
    expect(registerAccountMock).toHaveBeenCalledWith({
      email: VALID_EMAIL,
      firstName: VALID_FIRST_NAME,
      lastName: VALID_LAST_NAME,
      password: VALID_PASSWORD,
      countryCode: 'PE',
      telephoneNumber: NORMALIZED_PE_PHONE,
    });
    // Session is stored before the app advances, so a cold start is signed in.
    expect(saveSessionMock).toHaveBeenCalledWith({
      userId: 1,
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
    });
  });

  it('explains a duplicate account in Spanish and does not advance', async () => {
    registerAccountMock.mockResolvedValue({ statusCode: 201, data: null, message: 'ack' });
    const { onRegistered } = renderScreen();

    fillValidForm();
    fireEvent.press(screen.getByTestId('register-submit-button'));

    await waitFor(() =>
      expect(screen.getByTestId('register-submit-error').props.children).toMatch(
        /ya est[aá] registrado/i,
      ),
    );
    expect(onRegistered).not.toHaveBeenCalled();
    expect(saveSessionMock).not.toHaveBeenCalled();
  });

  it('re-normalizes the number when the country changes (RF-3)', async () => {
    registerAccountMock.mockResolvedValue(sessionResponse());
    renderScreen();

    fireEvent.press(screen.getByTestId('register-country-trigger'));
    fireEvent.press(screen.getByTestId('register-country-option-US'));
    expect(screen.getByText('+1')).toBeTruthy();

    fillValidForm();
    fireEvent.press(screen.getByTestId('register-submit-button'));

    await waitFor(() => expect(registerAccountMock).toHaveBeenCalled());
    expect(registerAccountMock).toHaveBeenCalledWith(
      expect.objectContaining({ countryCode: 'US', telephoneNumber: '+1999999999' }),
    );
  });

  it('surfaces the API Spanish message when the request fails (RF-26)', async () => {
    registerAccountMock.mockRejectedValue({
      response: { data: { message: 'El servicio no está disponible.' } },
    });
    const { onRegistered } = renderScreen();

    fillValidForm();
    fireEvent.press(screen.getByTestId('register-submit-button'));

    await waitFor(() =>
      expect(screen.getByTestId('register-submit-error').props.children).toBe(
        'El servicio no está disponible.',
      ),
    );
    expect(onRegistered).not.toHaveBeenCalled();
  });

  it('falls back to a generic Spanish message on an unknown failure (RF-26)', async () => {
    registerAccountMock.mockRejectedValue(new Error('network down'));
    renderScreen();

    fillValidForm();
    fireEvent.press(screen.getByTestId('register-submit-button'));

    await waitFor(() =>
      expect(screen.getByTestId('register-submit-error').props.children).toBe(
        'No pudimos completar el registro. Inténtalo de nuevo.',
      ),
    );
  });

  it('shows a spinner while the request is in flight (RF-20)', async () => {
    let resolveRequest: (value: Awaited<ReturnType<typeof registerAccount>>) => void = () => {};
    registerAccountMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
    );
    renderScreen();

    fillValidForm();
    fireEvent.press(screen.getByTestId('register-submit-button'));

    expect(screen.getByTestId('register-submit-spinner')).toBeTruthy();

    await act(async () => {
      resolveRequest(sessionResponse());
    });

    expect(screen.queryByTestId('register-submit-spinner')).toBeNull();
  });
});
