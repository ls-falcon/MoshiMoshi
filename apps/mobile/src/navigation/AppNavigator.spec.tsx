import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ComponentProps } from 'react';

import { loginAccount } from '../api/auth';
import { declineCall, fetchCallHistory } from '../api/calls';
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

jest.mock('../api/calls', () => ({ fetchCallHistory: jest.fn(), declineCall: jest.fn() }));
jest.mock('../api/device-token', () => ({
  registerDeviceToken: jest.fn(async () => undefined),
  clearDeviceToken: jest.fn(async () => undefined),
}));

jest.mock('../realtime/realtime-client', () => {
  const instances: unknown[] = [];
  class RealtimeClient {
    onTakeover = jest.fn();
    start = jest.fn();
    stop = jest.fn();
    constructor() {
      instances.push(this);
    }
  }
  return { RealtimeClient, __instances: instances };
});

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
const declineCallMock = declineCall as jest.MockedFunction<typeof declineCall>;

interface FakeRealtimeClient {
  onTakeover: jest.Mock;
  start: jest.Mock;
  stop: jest.Mock;
}

const realtimeMock = jest.requireMock('../realtime/realtime-client') as {
  __instances: FakeRealtimeClient[];
};

const tokenStorageMock = jest.requireMock('../services/storage/token-storage') as {
  getAccessToken: jest.Mock;
  getRefreshToken: jest.Mock;
};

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

async function signIn(props: ComponentProps<typeof AppNavigator> = {}) {
  loginAccountMock.mockResolvedValue({ statusCode: 200, data: SESSION, message: 'ok' });

  render(<AppNavigator {...props} />);

  fireEvent.changeText(screen.getByTestId('login-email-input'), 'user@example.com');
  fireEvent.changeText(screen.getByTestId('login-password-input'), 'correct horse battery');
  await pressAndFlush('login-submit-button');

  expect(screen.getByTestId('dashboard-open-history-button')).toBeTruthy();
}

/** Pushes a takeover frame through the socket the navigator opened. */
async function deliverTakeover(offer: unknown) {
  const client = realtimeMock.__instances[0];
  expect(client).toBeDefined();
  const handler = client.onTakeover.mock.calls[0]?.[0] as ((value: unknown) => void) | undefined;
  expect(handler).toBeDefined();
  await act(async () => {
    handler?.(offer);
  });
}

describe('AppNavigator call history reachability', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    realtimeMock.__instances.length = 0;
    tokenStorageMock.getAccessToken.mockResolvedValue(null);
    tokenStorageMock.getRefreshToken.mockResolvedValue(null);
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

describe('AppNavigator session restore and realtime offer (Spec 008 RF-1, Spec 009 RF-10)', () => {
  const OFFER = { callControlId: 'ctrl-9', callerNumber: '+51911111111', startedAtMs: 1 };

  beforeEach(() => {
    jest.clearAllMocks();
    realtimeMock.__instances.length = 0;
    tokenStorageMock.getAccessToken.mockResolvedValue(null);
    tokenStorageMock.getRefreshToken.mockResolvedValue(null);
    fetchCallHistoryMock.mockResolvedValue([]);
    declineCallMock.mockResolvedValue({ outcome: 'declined' });
  });

  it('restores a stored session on boot without asking the user to sign in', async () => {
    tokenStorageMock.getAccessToken.mockResolvedValue('restored-token');
    tokenStorageMock.getRefreshToken.mockResolvedValue('restored-refresh');

    render(<AppNavigator />);
    await act(async () => {});

    expect(screen.getByTestId('dashboard-open-history-button')).toBeTruthy();
    expect(screen.queryByTestId('login-email-input')).toBeNull();
  });

  it('opens the realtime channel with the session token and closes it on unmount (RF-1)', async () => {
    await signIn();

    const client = realtimeMock.__instances[0];
    expect(client.start).toHaveBeenCalledWith(expect.any(Function));

    act(() => {
      screen.unmount();
    });

    expect(client.stop).toHaveBeenCalled();
  });

  it('opens the offer screen when a takeover frame arrives (RF-1, RF-10)', async () => {
    await signIn();

    await deliverTakeover(OFFER);

    expect(screen.getByTestId('takeover-offer')).toBeTruthy();
    expect(screen.getByTestId('takeover-offer-number').props.children).toBe('+51911111111');
    expect(screen.getByText('Contestar')).toBeTruthy();
    expect(screen.getByText('Rechazar')).toBeTruthy();
  });

  it('declines through the API and returns to the dashboard (RF-6)', async () => {
    await signIn();
    await deliverTakeover(OFFER);

    await pressAndFlush('takeover-offer-decline');

    expect(declineCallMock).toHaveBeenCalledWith('access-token', 'ctrl-9');
    expect(screen.getByTestId('dashboard-open-history-button')).toBeTruthy();
  });

  it('delegates answering to the injected handler (RF-5)', async () => {
    const onAnswerOffer = jest.fn();

    await signIn({ onAnswerOffer });
    await deliverTakeover(OFFER);

    await pressAndFlush('takeover-offer-answer');

    expect(onAnswerOffer).toHaveBeenCalledWith(
      OFFER,
      expect.objectContaining({ accessToken: 'access-token' }),
    );
    expect(screen.getByTestId('dashboard-open-history-button')).toBeTruthy();
  });
});

describe('AppNavigator device token registration (Spec 009 RF-13, RF-16)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    realtimeMock.__instances.length = 0;
    tokenStorageMock.getAccessToken.mockResolvedValue(null);
    tokenStorageMock.getRefreshToken.mockResolvedValue(null);
    fetchCallHistoryMock.mockResolvedValue([]);
  });

  it('registers the device for the session and forgets it on unmount', async () => {
    const sync = { start: jest.fn(), stop: jest.fn(async () => undefined) };
    const createDeviceTokenSync = jest.fn(() => sync) as unknown as NonNullable<
      ComponentProps<typeof AppNavigator>
    >['createDeviceTokenSync'];

    await signIn({ createDeviceTokenSync });

    expect(createDeviceTokenSync).toHaveBeenCalledWith('access-token');
    expect(sync.start).toHaveBeenCalledTimes(1);

    await act(async () => {
      screen.unmount();
    });

    expect(sync.stop).toHaveBeenCalledTimes(1);
  });

  it('does not register a device before a session exists (RF-13)', () => {
    const createDeviceTokenSync = jest.fn();

    render(<AppNavigator createDeviceTokenSync={createDeviceTokenSync as never} />);

    expect(createDeviceTokenSync).not.toHaveBeenCalled();
  });
});