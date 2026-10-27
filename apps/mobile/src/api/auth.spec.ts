import { apiClient } from './client';
import {
  extractApiErrorMessage,
  extractApiStatus,
  loginAccount,
  registerAccount,
  signOut,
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
      firstName: 'Ana',
      lastName: 'Quispe',
      password: 'SecurePassword123',
      countryCode: 'PE',
      telephoneNumber: '+51999999999',
    };

    await expect(registerAccount(payload)).resolves.toEqual(envelope);
    expect(mockPost).toHaveBeenCalledWith('/auth/register', payload);
  });



  it('posts the sign-in credentials and returns the session pair (RF-15, RF-17)', async () => {
    const envelope = {
      statusCode: 200,
      data: { userId: 7, accessToken: 'access.jwt', refreshToken: 'a'.repeat(64) },
      message: 'Inicio de sesión exitoso.',
    };
    mockPost.mockResolvedValue({ data: envelope });

    const payload = { email: 'user@example.com', password: 'correct horse battery' };

    await expect(loginAccount(payload)).resolves.toEqual(envelope);
    expect(mockPost).toHaveBeenCalledWith('/auth/login', payload);
  });

  it('posts the refresh token to the logout route (Spec 013 RF-4)', async () => {
    mockPost.mockResolvedValue({
      data: { statusCode: 200, data: null, message: 'Sesión cerrada correctamente.' },
    });

    await expect(signOut('a'.repeat(64))).resolves.toBeUndefined();
    expect(mockPost).toHaveBeenCalledWith('/auth/logout', { refreshToken: 'a'.repeat(64) });
  });

  it('swallows a failed revocation so the local sign-out proceeds (Spec 013 RF-9)', async () => {
    mockPost.mockRejectedValue(new Error('Network Error'));

    await expect(signOut('a'.repeat(64))).resolves.toBeUndefined();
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
