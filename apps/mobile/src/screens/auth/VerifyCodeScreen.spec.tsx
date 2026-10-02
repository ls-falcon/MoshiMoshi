import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { resendVerificationCode, verifyPhoneCode } from '../../api/auth';
import type { VerifiedSession } from '../../api/auth';
import { saveSession } from '../../auth/session';
import { VerifyCodeScreen } from './VerifyCodeScreen';

jest.mock('../../api/auth', () => ({
  verifyPhoneCode: jest.fn(),
  resendVerificationCode: jest.fn(),
  extractApiErrorMessage: (error: unknown, fallback: string) => {
    const message = (error as { response?: { data?: { message?: unknown } } } | null)?.response?.data
      ?.message;
    return typeof message === 'string' && message.length > 0 ? message : fallback;
  },
}));

jest.mock('../../auth/session', () => ({ saveSession: jest.fn() }));

const verifyPhoneCodeMock = verifyPhoneCode as jest.MockedFunction<typeof verifyPhoneCode>;
const resendVerificationCodeMock =
  resendVerificationCode as jest.MockedFunction<typeof resendVerificationCode>;
const saveSessionMock = saveSession as jest.MockedFunction<typeof saveSession>;

const EMAIL = 'user@example.com';
const TELEPHONE = '+51999999999';
const CODE = '123456';

const VERIFIED_SESSION: VerifiedSession = {
  accessToken: 'access-token',
  refreshToken: 'refresh-token',
  user: { userId: 1, email: EMAIL, telnyxNumber: '+18005550100', isVerified: true },
};

function renderScreen() {
  const onVerified = jest.fn();
  const onChangeNumber = jest.fn();
  render(
    <VerifyCodeScreen
      email={EMAIL}
      telephoneNumber={TELEPHONE}
      onVerified={onVerified}
      onChangeNumber={onChangeNumber}
    />,
  );
  return { onVerified, onChangeNumber };
}

function enterCode(value: string) {
  fireEvent.changeText(screen.getByTestId('verify-code-input'), value);
}

describe('VerifyCodeScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    saveSessionMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows the 10-minute countdown and the destination number (RF-21)', () => {
    renderScreen();

    expect(screen.getByTestId('verify-countdown').props.children).toBe(
      'El código vence en 10:00',
    );
    expect(
      screen.getByText(`Enviamos un código de 6 dígitos a ${TELEPHONE}.`),
    ).toBeTruthy();
  });

  it('keeps only digits and truncates to six (RF-21)', () => {
    renderScreen();

    enterCode('12a34-5678');

    expect(screen.getByTestId('verify-code-input').props.value).toBe(CODE);
  });

  it('guards submission until the code is complete (RF-21)', () => {
    renderScreen();

    enterCode('123');
    fireEvent.press(screen.getByTestId('verify-submit-button'));

    expect(verifyPhoneCodeMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('verify-error').props.children).toBe(
      'Ingresa los 6 dígitos del código.',
    );
  });

  it('persists the session before reporting verification (RF-22)', async () => {
    verifyPhoneCodeMock.mockResolvedValue({
      statusCode: 200,
      data: VERIFIED_SESSION,
      message: 'ok',
    });
    const { onVerified } = renderScreen();

    enterCode(CODE);
    fireEvent.press(screen.getByTestId('verify-submit-button'));

    await waitFor(() => expect(onVerified).toHaveBeenCalledWith(VERIFIED_SESSION));
    expect(verifyPhoneCodeMock).toHaveBeenCalledWith({ email: EMAIL, code: CODE });
    expect(saveSessionMock).toHaveBeenCalledWith({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
    });
  });

  it('shows the Spanish error and stores nothing when verification fails (RF-26)', async () => {
    verifyPhoneCodeMock.mockRejectedValue({
      response: { data: { message: 'El código de verificación es incorrecto. Inténtalo de nuevo.' } },
    });
    const { onVerified } = renderScreen();

    enterCode(CODE);
    fireEvent.press(screen.getByTestId('verify-submit-button'));

    await waitFor(() =>
      expect(screen.getByTestId('verify-error').props.children).toBe(
        'El código de verificación es incorrecto. Inténtalo de nuevo.',
      ),
    );
    expect(saveSessionMock).not.toHaveBeenCalled();
    expect(onVerified).not.toHaveBeenCalled();
  });

  it('shows a spinner while verifying (RF-21)', () => {
    verifyPhoneCodeMock.mockImplementation(
      () => new Promise<Awaited<ReturnType<typeof verifyPhoneCode>>>(() => {}),
    );
    renderScreen();

    enterCode(CODE);
    fireEvent.press(screen.getByTestId('verify-submit-button'));

    expect(screen.getByTestId('verify-submit-spinner')).toBeTruthy();
  });

  it('clears the code, restarts the countdown, and confirms a resend (RF-21)', async () => {
    resendVerificationCodeMock.mockResolvedValue({
      statusCode: 201,
      data: { email: EMAIL },
      message: 'ack',
    });
    renderScreen();

    enterCode(CODE);
    fireEvent.press(screen.getByTestId('verify-resend-button'));

    await waitFor(() =>
      expect(screen.getByTestId('verify-resend-notice').props.children).toBe(
        'Te enviamos un nuevo código por SMS.',
      ),
    );
    expect(resendVerificationCodeMock).toHaveBeenCalledWith(EMAIL);
    expect(screen.getByTestId('verify-code-input').props.value).toBe('');
    expect(screen.getByTestId('verify-countdown').props.children).toBe(
      'El código vence en 10:00',
    );
  });

  it('surfaces a 429 resend limit in Spanish without losing the form (RF-14, RF-26)', async () => {
    resendVerificationCodeMock.mockRejectedValue({
      response: {
        data: {
          message: 'Solicitaste demasiados códigos. Espera unos minutos antes de intentar de nuevo.',
        },
      },
    });
    renderScreen();

    enterCode(CODE);
    fireEvent.press(screen.getByTestId('verify-resend-button'));

    await waitFor(() =>
      expect(screen.getByTestId('verify-resend-error').props.children).toBe(
        'Solicitaste demasiados códigos. Espera unos minutos antes de intentar de nuevo.',
      ),
    );
    expect(screen.getByTestId('verify-code-input').props.value).toBe(CODE);
  });

  it('lets the user go back and change the number', () => {
    const { onChangeNumber } = renderScreen();

    fireEvent.press(screen.getByTestId('verify-change-number-button'));

    expect(onChangeNumber).toHaveBeenCalledTimes(1);
  });
});
