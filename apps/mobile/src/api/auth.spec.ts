import { apiClient } from './client';
import {
  extractApiErrorMessage,
  extractApiStatus,
  loginAccount,
  registerAccount,
  resendVerificationCode,
  verifyPhoneCode,
} from './auth';

jest.mock('./client', () => ({ apiClient: { post: jest.fn() } }));

const mockPost = apiClient.post as unknown as jest.Mock;

describe('auth API client', () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  it('posts the registration payload and unwraps the shared envelope (RF-1)', async () => {
    const envelope = {
      statusCode: 201,
      data: { email: 'user@example.com' },
      message: 'Solicitud aceptada.',
    };
    mockPost.mockResolvedValue({ data: envelope });

    const payload = {
      email: 'user@example.com',
      password: 'SecurePassword123',
      countryCode: 'PE',
      telephoneNumber: '+51999999999',
    };

    await expect(registerAccount(payload)).resolves.toEqual(envelope);
    expect(mockPost).toHaveBeenCalledWith('/auth/register', payload);
  });

  it('posts the verification code and returns the session (RF-10, RF-11)', async () => {
    const envelope = {
      statusCode: 200,
      data: {
        accessToken: 'access.jwt',
        refreshToken: 'refresh.jwt',
        user: {
          userId: 1,
          email: 'user@example.com',
          telnyxNumber: '+18005550100',
          isVerified: true,
        },
      },
      message: 'Tu número de teléfono fue verificado correctamente.',
    };
    mockPost.mockResolvedValue({ data: envelope });

    await expect(verifyPhoneCode({ email: 'user@example.com', code: '123456' })).resolves.toEqual(
      envelope,
    );
    expect(mockPost).toHaveBeenCalledWith('/auth/verify-phone', {
      email: 'user@example.com',
      code: '123456',
    });
  });

  it('posts the resend request (RF-14)', async () => {
    const envelope = {
      statusCode: 201,
      data: { email: 'user@example.com' },
      message: 'Solicitud aceptada.',
    };
    mockPost.mockResolvedValue({ data: envelope });

    await expect(resendVerificationCode('user@example.com')).resolves.toEqual(envelope);
    expect(mockPost).toHaveBeenCalledWith('/auth/resend-code', { email: 'user@example.com' });
  });

  it('posts the sign-in credentials and returns the session pair (RF-15, RF-17)', async () => {
    const envelope = {
      statusCode: 200,
      data: { accessToken: 'access.jwt', refreshToken: 'a'.repeat(64) },
      message: 'Inicio de sesión exitoso.',
    };
    mockPost.mockResolvedValue({ data: envelope });

    const payload = { email: 'user@example.com', password: 'correct horse battery' };

    await expect(loginAccount(payload)).resolves.toEqual(envelope);
    expect(mockPost).toHaveBeenCalledWith('/auth/login', payload);
  });
});

describe('extractApiErrorMessage', () => {
  const fallback = 'Algo salió mal. Inténtalo de nuevo.';

  it('returns a server string message verbatim', () => {
    const error = { response: { data: { message: 'El código es incorrecto.' } } };

    expect(extractApiErrorMessage(error, fallback)).toBe('El código es incorrecto.');
  });

  it('joins an array of validation messages', () => {
    const error = { response: { data: { message: ['El correo es inválido', 'La clave es corta'] } } };

    expect(extractApiErrorMessage(error, fallback)).toBe('El correo es inválido\nLa clave es corta');
  });

  it('falls back for a network error with no response body', () => {
    expect(extractApiErrorMessage(new Error('Network Error'), fallback)).toBe(fallback);
  });

  it('falls back for null and for an empty message', () => {
    expect(extractApiErrorMessage(null, fallback)).toBe(fallback);
    expect(extractApiErrorMessage({ response: { data: { message: '' } } }, fallback)).toBe(fallback);
  });
});

describe('extractApiStatus', () => {
  it('reads the HTTP status from an Axios failure', () => {
    expect(extractApiStatus({ response: { status: 429 } })).toBe(429);
    expect(extractApiStatus({ response: { status: 401 } })).toBe(401);
  });

  it('returns null for a network error, null, or a non-numeric status', () => {
    expect(extractApiStatus(new Error('Network Error'))).toBeNull();
    expect(extractApiStatus(null)).toBeNull();
    expect(extractApiStatus({ response: { status: '429' } })).toBeNull();
  });
});
