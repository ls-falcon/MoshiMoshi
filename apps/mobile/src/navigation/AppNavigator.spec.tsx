import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { loginAccount } from '../api/auth';
import { fetchCallHistory } from '../api/calls';
import { AppNavigator } from './AppNavigator';

jest.mock('../api/auth', () => ({
  loginAccount: jest.fn(),
  extractApiErrorMessage: (error: unknown, fallback: string) => {
    const message = (error as { response?: { data?: { message?: unknown } } } | null)?.response?.data
      ?.message;
    return typeof message === 'string' && message.length > 0 ? message : fallback;
  },
  extractApiStatus: () => null,
}));

jest.mock('../api/calls', () => ({ fetchCallHistory: jest.fn() }));

jest.mock('../services/storage/token-storage', () => ({
  saveTokens: jest.fn().mockResolvedValue(undefined),
  getAccessToken: jest.fn().mockResolvedValue(null),
  getRefreshToken: jest.fn().mockResolvedValue(null),
  clearTokens: jest.fn().mockResolvedValue(undefined),
  ACCESS_TOKEN_KEY: 'access_token',
  REFRESH_TOKEN_KEY: 'refresh_token',
}));

const loginAccountMock = loginAccount as jest.MockedFunction<typeof loginAccount>;
const fetchCallHistoryMock = fetchCallHistory as jest.MockedFunction<typeof fetchCallHistory>;

const SESSION = { accessToken: 'access-token', refreshToken: 'refresh-token' };

/**
 * This spec drives three screens (login -> dashboard -> history) rather than
 * rendering one in isolation, so each test crosses several async boundaries.
 * Jest's 5s default is occasionally too tight when the full suite runs suites in
 * parallel on a loaded machine, which showed up as intermittent timeouts. The
 * assertions themselves are synchronous after `act`, so a longer budget costs
 * nothing when the machine is idle.
 */
jest.setTimeout(30000);

/**
 * Presses a control and flushes the resulting async state transition inside
 * `act`, then asserts synchronously.
 *
 * This deliberately avoids `waitFor`. Every navigation step here is a resolved
 * promise, so the settled state is known immediately; polling for it only makes
 * the suite sensitive to how loaded the machine is when several workers run at
 * once, which showed up as intermittent timeouts.
 */
async function pressAndFlush(testID: string) {
  await act(async () => {
    fireEvent.press(screen.getByTestId(testID));
  });
}

async function signIn() {
  loginAccountMock.mockResolvedValue({ statusCode: 200, data: SESSION, message: 'ok' });

  render(<AppNavigator />);

  fireEvent.changeText(screen.getByTestId('login-email-input'), 'user@example.com');
  fireEvent.changeText(screen.getByTestId('login-password-input'), 'correct horse battery');
  await pressAndFlush('login-submit-button');

  expect(screen.getByTestId('dashboard-open-history-button')).toBeTruthy();
}

describe('AppNavigator call history reachability', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    fetchCallHistoryMock.mockResolvedValue([]);
  });

  it('reaches the call history from the dashboard and returns to it', async () => {
    await signIn();

    await pressAndFlush('dashboard-open-history-button');

    expect(screen.getByTestId('call-history-list')).toBeTruthy();
    expect(fetchCallHistoryMock).toHaveBeenCalledWith('access-token');

    await pressAndFlush('call-history-back-button');

    expect(screen.getByTestId('dashboard-open-history-button')).toBeTruthy();
  });

  it('does not offer the history before a session exists', () => {
    render(<AppNavigator />);

    expect(screen.queryByTestId('dashboard-open-history-button')).toBeNull();
    expect(fetchCallHistoryMock).not.toHaveBeenCalled();
  });

  it('sends the signed-in access token, never a user id, to the history endpoint', async () => {
    await signIn();

    await pressAndFlush('dashboard-open-history-button');

    expect(fetchCallHistoryMock).toHaveBeenCalledTimes(1);
    expect(fetchCallHistoryMock).toHaveBeenCalledWith('access-token');
  });
});