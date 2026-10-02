import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { registerAccount } from '../../api/auth';
import { RegisterScreen } from './RegisterScreen';

jest.mock('../../api/auth', () => ({
  registerAccount: jest.fn(),
  extractApiErrorMessage: (error: unknown, fallback: string) => {
    const message = (error as { response?: { data?: { message?: unknown } } } | null)?.response?.data
      ?.message;
    return typeof message === 'string' && message.length > 0 ? message : fallback;
  },
}));

const registerAccountMock = registerAccount as jest.MockedFunction<typeof registerAccount>;

const VALID_EMAIL = 'user@example.com';
const VALID_PASSWORD = 'supersecret';
const VALID_PHONE = '999999999';
const NORMALIZED_PE_PHONE = '+51999999999';

function renderScreen() {
  const onRegistered = jest.fn();
  render(<RegisterScreen onRegistered={onRegistered} />);
  return { onRegistered };
}

function fillValidForm() {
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

    expect(screen.getByTestId('register-country-PE').props.accessibilityState.selected).toBe(true);
    expect(screen.getByText('+51')).toBeTruthy();
  });

  it('shows the Spanish required-field errors and does not call the API (RF-20, RF-26)', () => {
    renderScreen();

    fireEvent.press(screen.getByTestId('register-submit-button'));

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

  it('submits the E.164 number and advances to verification (RF-3, RF-5)', async () => {
    registerAccountMock.mockResolvedValue({
      statusCode: 201,
      data: { email: VALID_EMAIL },
      message: 'Si la información es válida, recibirás un código de verificación por SMS.',
    });
    const { onRegistered } = renderScreen();

    fillValidForm();
    fireEvent.press(screen.getByTestId('register-submit-button'));

    await waitFor(() =>
      expect(onRegistered).toHaveBeenCalledWith({
        email: VALID_EMAIL,
        telephoneNumber: NORMALIZED_PE_PHONE,
      }),
    );
    expect(registerAccountMock).toHaveBeenCalledWith({
      email: VALID_EMAIL,
      password: VALID_PASSWORD,
      countryCode: 'PE',
      telephoneNumber: NORMALIZED_PE_PHONE,
    });
  });

  it('re-normalizes the number when the country changes (RF-3)', async () => {
    registerAccountMock.mockResolvedValue({
      statusCode: 201,
      data: { email: VALID_EMAIL },
      message: 'ack',
    });
    renderScreen();

    fireEvent.press(screen.getByTestId('register-country-US'));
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
      resolveRequest({ statusCode: 201, data: { email: VALID_EMAIL }, message: 'ack' });
    });

    expect(screen.queryByTestId('register-submit-spinner')).toBeNull();
  });
});
