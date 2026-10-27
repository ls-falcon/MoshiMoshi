import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';

import { apiClient, setSessionRefreshedHandler, setUnauthorizedHandler } from './client';

jest.mock('../config/env', () => ({ API_BASE_URL: 'http://api.test' }));
jest.mock('../auth/session', () => ({
  loadSession: jest.fn(),
  saveSession: jest.fn(),
}));

const sessionMock = jest.requireMock('../auth/session') as {
  loadSession: jest.Mock;
  saveSession: jest.Mock;
};

const STORED = { userId: 7, accessToken: 'access-token', refreshToken: 'refresh-token' };
const ROTATED = { userId: 7, accessToken: 'fresh-token', refreshToken: 'fresh-refresh' };

function envelope(data: unknown): AxiosResponse {
  return {
    data: { statusCode: 200, data, message: 'ok' },
    status: 200,
    statusText: 'OK',
    headers: {},
    config: {},
  } as AxiosResponse;
}

function rejectUnauthorized(config: InternalAxiosRequestConfig): never {
  // A rejected plain reason with a `response.status`, which is all the
  // interceptor reads; it need not be a real AxiosError.
  throw { response: { status: 401 }, config };
}

describe('api client token rotation (Spec 002 RF-5, RF-7)', () => {
  let adapter: jest.Mock;
  let unauthorizedHandler: jest.Mock;
  let refreshedHandler: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    sessionMock.loadSession.mockResolvedValue(STORED);
    sessionMock.saveSession.mockResolvedValue(undefined);

    unauthorizedHandler = jest.fn();
    refreshedHandler = jest.fn();
    setUnauthorizedHandler(unauthorizedHandler);
    setSessionRefreshedHandler(refreshedHandler);

    adapter = jest.fn(async (config: InternalAxiosRequestConfig) => {
      if (config.url === '/auth/refresh') {
        return envelope(ROTATED);
      }
      if (config.headers.Authorization !== 'Bearer fresh-token') {
        return rejectUnauthorized(config);
      }
      return envelope(null);
    });
    apiClient.defaults.adapter = adapter as unknown as AxiosAdapter;
  });

  afterEach(() => {
    setUnauthorizedHandler(null);
    setSessionRefreshedHandler(null);
  });

  it('rotates once on a 401 and replays the request with the fresh token', async () => {
    await expect(
      apiClient.get('/protected', { headers: { Authorization: 'Bearer access-token' } }),
    ).resolves.toMatchObject({ status: 200 });

    expect(sessionMock.saveSession).toHaveBeenCalledWith(ROTATED);
    expect(refreshedHandler).toHaveBeenCalledWith(ROTATED);
    expect(unauthorizedHandler).not.toHaveBeenCalled();
    // The failed attempt, the refresh POST, and the replay.
    expect(adapter).toHaveBeenCalledTimes(3);
  });

  it('does not refresh a 401 from an auth endpoint', async () => {
    await expect(apiClient.post('/auth/login', { email: 'a@b.c' })).rejects.toBeDefined();

    expect(adapter).toHaveBeenCalledTimes(1);
    expect(unauthorizedHandler).toHaveBeenCalledTimes(1);
    expect(sessionMock.loadSession).not.toHaveBeenCalled();
  });

  it('ends the session when rotation fails', async () => {
    adapter.mockImplementation(async (config: InternalAxiosRequestConfig) =>
      rejectUnauthorized(config),
    );

    await expect(apiClient.get('/protected')).rejects.toBeDefined();

    expect(unauthorizedHandler).toHaveBeenCalledTimes(1);
    expect(sessionMock.saveSession).not.toHaveBeenCalled();
  });

  it('shares one rotation across concurrent 401s', async () => {
    const responses = await Promise.all([
      apiClient.get('/a', { headers: { Authorization: 'Bearer access-token' } }),
      apiClient.get('/b', { headers: { Authorization: 'Bearer access-token' } }),
    ]);

    expect(responses).toHaveLength(2);
    // Exactly one rotation whether the 401s overlap in time (single-flight) or
    // are staggered (the second replays with the already-rotated token).
    const refreshCalls = adapter.mock.calls.filter(
      ([config]: [InternalAxiosRequestConfig]) => config.url === '/auth/refresh',
    );
    expect(refreshCalls).toHaveLength(1);
    expect(sessionMock.saveSession).toHaveBeenCalledTimes(1);
  });

  it('ignores a transport failure that carries no status', async () => {
    adapter.mockImplementation(async () => {
      throw new Error('offline');
    });

    await expect(apiClient.get('/protected')).rejects.toBeDefined();

    expect(unauthorizedHandler).not.toHaveBeenCalled();
    expect(sessionMock.loadSession).not.toHaveBeenCalled();
  });
});
