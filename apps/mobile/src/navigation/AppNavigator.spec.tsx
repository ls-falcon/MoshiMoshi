import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ComponentProps } from 'react';

import { loginAccount, signOut } from '../api/auth';
import { declineCall, fetchCallDetail, fetchCallHistory } from '../api/calls';
import { fetchUserProfile } from '../api/user';
import { resetLiveCallManagerForTests } from '../services/telephony/live-call-manager';
import { AppNavigator } from './AppNavigator';

jest.mock('../api/auth', () => ({
  loginAccount: jest.fn(),
  signOut: jest.fn(async () => undefined),
  extractApiErrorMessage: (error: unknown, fallback: string) => {
    const message = (error as { response?: { data?: { message?: unknown } } } | null)?.response?.data
      ?.message;
    return typeof message === 'string' && message.length > 0 ? message : fallback;
  },
  extractApiStatus: () => null,
}));

jest.mock('../api/calls', () => ({
  fetchCallHistory: jest.fn(),
  fetchCallDetail: jest.fn(),
  declineCall: jest.fn(),
  sendToVoicemail: jest.fn(),
  fetchActiveScreening: jest.fn(async () => null),
}));
jest.mock('../api/device-token', () => ({
  registerDeviceToken: jest.fn(async () => undefined),
  clearDeviceToken: jest.fn(async () => undefined),
}));
jest.mock('../api/user', () => ({
  fetchUserProfile: jest.fn(async () => ({
    userId: 7,
    email: 'user@example.com',
    firstName: 'María',
    lastName: 'Quispe',
    telnyxNumber: '+18005550100',
  })),
}));
jest.mock('../api/client', () => {
  let unauthorizedHandler: (() => void) | null = null;
  let sessionRefreshedHandler:
    | ((session: { userId: number; accessToken: string; refreshToken: string }) => void)
    | null = null;
  return {
    apiClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn() },
    setUnauthorizedHandler: jest.fn((next: (() => void) | null) => {
      unauthorizedHandler = next;
    }),
    setSessionRefreshedHandler: jest.fn(
      (
        next:
          | ((session: { userId: number; accessToken: string; refreshToken: string }) => void)
          | null,
      ) => {
        sessionRefreshedHandler = next;
      },
    ),
    __triggerUnauthorized: () => unauthorizedHandler?.(),
    __triggerSessionRefreshed: (session: {
      userId: number;
      accessToken: string;
      refreshToken: string;
    }) => sessionRefreshedHandler?.(session),
  };
});
jest.mock('../services/storage/profile-cache', () => ({
  loadCachedProfile: jest.fn(async () => null),
  saveCachedProfile: jest.fn(async () => undefined),
  clearCachedProfile: jest.fn(async () => undefined),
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
  getUserId: jest.fn().mockResolvedValue(null),
  clearTokens: jest.fn().mockResolvedValue(undefined),
  ACCESS_TOKEN_KEY: 'access_token',
  REFRESH_TOKEN_KEY: 'refresh_token',
  USER_ID_KEY: 'user_id',
}));

const loginAccountMock = loginAccount as jest.MockedFunction<typeof loginAccount>;
const signOutMock = signOut as jest.MockedFunction<typeof signOut>;
const fetchCallHistoryMock = fetchCallHistory as jest.MockedFunction<typeof fetchCallHistory>;
const fetchCallDetailMock = fetchCallDetail as jest.MockedFunction<typeof fetchCallDetail>;
const declineCallMock = declineCall as jest.MockedFunction<typeof declineCall>;
const fetchUserProfileMock = fetchUserProfile as jest.MockedFunction<typeof fetchUserProfile>;

const profileCacheMock = jest.requireMock('../services/storage/profile-cache') as {
  loadCachedProfile: jest.Mock;
  saveCachedProfile: jest.Mock;
  clearCachedProfile: jest.Mock;
};

const deviceTokenMock = jest.requireMock('../api/device-token') as {
  registerDeviceToken: jest.Mock;
  clearDeviceToken: jest.Mock;
};

const PROFILE = {
  userId: 7,
  email: 'user@example.com',
  firstName: 'María',
  lastName: 'Quispe',
  telnyxNumber: '+18005550100',
};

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
  getUserId: jest.Mock;
  clearTokens: jest.Mock;
};

const clientMock = jest.requireMock('../api/client') as {
  setUnauthorizedHandler: jest.Mock;
  setSessionRefreshedHandler: jest.Mock;
  __triggerUnauthorized: () => void;
  __triggerSessionRefreshed: (session: {
    userId: number;
    accessToken: string;
    refreshToken: string;
  }) => void;
};

const SESSION = { userId: 7, accessToken: 'access-token', refreshToken: 'refresh-token' };

/**
 * Drives several screens (landing -> login -> shell -> takeover), so each test
 * crosses async boundaries. Jest's 5s default is occasionally too tight under a
 * loaded multi-worker run; the assertions are synchronous after `act`.
 */
jest.setTimeout(30000);

/**
 * Presses a control and flushes the resulting async state transition inside
 * `act`, then asserts synchronously. Every navigation step here is a resolved
 * promise, so the settled state is known immediately and `waitFor` polling would
 * only make the suite sensitive to machine load.
 */
async function pressAndFlush(testID: string) {
  await act(async () => {
    fireEvent.press(screen.getByTestId(testID));
  });
}

/** From the landing screen, reach the login form. */
async function goToLogin() {
  await pressAndFlush('initial-login-button');
  expect(screen.getByTestId('login-email-input')).toBeTruthy();
}

async function signIn(props: ComponentProps<typeof AppNavigator> = {}) {
  loginAccountMock.mockResolvedValue({ statusCode: 200, data: SESSION, message: 'ok' });

  render(<AppNavigator {...props} />);

  await goToLogin();
  fireEvent.changeText(screen.getByTestId('login-email-input'), 'user@example.com');
  fireEvent.changeText(screen.getByTestId('login-password-input'), 'correct horse battery');
  await pressAndFlush('login-submit-button');

  expect(screen.getByTestId('call-history-list')).toBeTruthy();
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

describe('AppNavigator landing flow', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    realtimeMock.__instances.length = 0;
    tokenStorageMock.getAccessToken.mockResolvedValue(null);
    tokenStorageMock.getRefreshToken.mockResolvedValue(null);
    tokenStorageMock.getUserId.mockResolvedValue(null);
    fetchCallHistoryMock.mockResolvedValue([]);
  });

  it('starts on the landing screen with both entry actions', () => {
    render(<AppNavigator />);

    expect(screen.getByTestId('initial-login-button')).toBeTruthy();
    expect(screen.getByTestId('initial-register-button')).toBeTruthy();
    expect(screen.queryByTestId('login-email-input')).toBeNull();
    expect(fetchCallHistoryMock).not.toHaveBeenCalled();
  });

  it('opens the login form from the landing screen and can go back', async () => {
    render(<AppNavigator />);

    await goToLogin();
    await pressAndFlush('login-back-button');

    expect(screen.getByTestId('initial-login-button')).toBeTruthy();
  });

  it('opens the register screen from the landing screen', async () => {
    render(<AppNavigator />);

    await pressAndFlush('initial-register-button');

    expect(screen.getByTestId('register-email-input')).toBeTruthy();
  });
});

describe('AppNavigator signed-in shell', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    realtimeMock.__instances.length = 0;
    tokenStorageMock.getAccessToken.mockResolvedValue(null);
    tokenStorageMock.getRefreshToken.mockResolvedValue(null);
    tokenStorageMock.getUserId.mockResolvedValue(null);
    fetchCallHistoryMock.mockResolvedValue([]);
  });

  it('lands on the call history and loads it with the session token', async () => {
    await signIn();

    expect(fetchCallHistoryMock).toHaveBeenCalledWith('access-token');
    expect(screen.getByTestId('tab-history')).toBeTruthy();
    expect(screen.getByTestId('tab-configuration')).toBeTruthy();
    expect(screen.getByTestId('tab-profile')).toBeTruthy();
  });

  it('opens the call detail when a history row is pressed (Spec 004 RF-23)', async () => {
    const item = {
      callId: 7,
      originNumber: '+51911111111',
      startedAt: '2026-10-02T12:00:00.000Z',
      endedAt: '2026-10-02T12:01:05.000Z',
      durationSeconds: 65,
      status: 'COMPLETED',
      statusLabel: 'Llamada completada',
      hasTranscript: false,
      blockedRange: null,
    };
    fetchCallHistoryMock.mockResolvedValue([item]);
    fetchCallDetailMock.mockResolvedValue({
      ...item,
      screeningTranscript: null,
      voicemailTranscript: null,
      riskLevel: null,
    });

    await signIn();
    await pressAndFlush('call-row-7');

    await waitFor(() =>
      expect(fetchCallDetailMock).toHaveBeenCalledWith('access-token', 7),
    );
    expect(screen.getByTestId('call-detail-number')).toBeTruthy();
  });

  it('switches to the configuration hub and back to the history', async () => {
    await signIn();

    await pressAndFlush('tab-configuration');
    expect(screen.getByTestId('configuration-blocked-prefixes')).toBeTruthy();

    await pressAndFlush('tab-history');
    expect(screen.getByTestId('call-history-list')).toBeTruthy();
  });

  it('opens the profile tab with the assigned virtual number', async () => {
    await signIn();

    await pressAndFlush('tab-profile');
    expect(screen.getByTestId('profile-name-input')).toBeTruthy();
  });
});

describe('AppNavigator session restore and realtime offer (Spec 008 RF-1, Spec 009 RF-10)', () => {
  const OFFER = {
    callControlId: 'ctrl-9',
    callerNumber: '+51911111111',
    startedAtMs: 1,
    deadlineAtMs: Date.now() + 60_000,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    realtimeMock.__instances.length = 0;
    tokenStorageMock.getAccessToken.mockResolvedValue(null);
    tokenStorageMock.getRefreshToken.mockResolvedValue(null);
    tokenStorageMock.getUserId.mockResolvedValue(null);
    fetchCallHistoryMock.mockResolvedValue([]);
    declineCallMock.mockResolvedValue({ outcome: 'declined' });
    // The live-call manager is a process registry (one Telnyx client per process),
    // so each test starts without one.
    resetLiveCallManagerForTests();
  });

  it('restores a stored session on boot without asking the user to sign in', async () => {
    tokenStorageMock.getAccessToken.mockResolvedValue('restored-token');
    tokenStorageMock.getRefreshToken.mockResolvedValue('restored-refresh');
    tokenStorageMock.getUserId.mockResolvedValue(7);

    render(<AppNavigator />);
    await act(async () => {});

    expect(screen.getByTestId('call-history-list')).toBeTruthy();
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

  it('opens the offer overlay when a takeover frame arrives (RF-1, RF-10)', async () => {
    await signIn();

    await deliverTakeover(OFFER);

    expect(screen.getByTestId('takeover-offer')).toBeTruthy();
    expect(screen.getByTestId('takeover-offer-number').props.children).toBe('+51911111111');
    expect(screen.getByText('Contestar')).toBeTruthy();
    expect(screen.getByText('Rechazar')).toBeTruthy();
  });

  it('declines through the API and returns to the shell (RF-6)', async () => {
    await signIn();
    await deliverTakeover(OFFER);

    await pressAndFlush('takeover-offer-decline');

    expect(declineCallMock).toHaveBeenCalledWith('access-token', 'ctrl-9');
    expect(screen.getByTestId('call-history-list')).toBeTruthy();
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
    expect(screen.getByTestId('call-history-list')).toBeTruthy();
  });

  it('opens the in-call screen on the answered offer (Spec 014 RF-4)', async () => {
    const manager = {
      beginOffer: jest.fn(),
      acceptTakeover: jest.fn(() => new Promise(() => undefined)),
      subscribe: jest.fn(() => () => undefined),
      call: { callControlId: 'ctrl-9', callerNumber: '+51911111111', startedAtMs: 1 },
      toggleMute: jest.fn(),
      toggleSpeaker: jest.fn(),
      hangUp: jest.fn(),
      release: jest.fn(async () => undefined),
      isMuted: false,
      isSpeakerOn: false,
      muteLabel: 'Silenciar',
      speakerLabel: 'Altavoz',
      hangupLabel: 'Colgar',
      banner: null,
    };
    const createCallManager = jest.fn(() => manager) as never;

    await signIn({ createCallManager });
    await deliverTakeover(OFFER);

    await pressAndFlush('takeover-offer-answer');

    expect(createCallManager).toHaveBeenCalledWith('access-token');
    expect(manager.beginOffer).toHaveBeenCalledWith({
      callControlId: 'ctrl-9',
      callerNumber: '+51911111111',
      startedAtMs: 1,
    });
    expect(screen.getByTestId('active-call-connecting')).toBeTruthy();
    expect(screen.queryByTestId('call-history-list')).toBeNull();
  });
});

describe('AppNavigator device token registration (Spec 009 RF-13, RF-16)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    realtimeMock.__instances.length = 0;
    tokenStorageMock.getAccessToken.mockResolvedValue(null);
    tokenStorageMock.getRefreshToken.mockResolvedValue(null);
    tokenStorageMock.getUserId.mockResolvedValue(null);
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
    // A rebuild/remount is not a sign-out: the backend row must survive.
    expect(deviceTokenMock.clearDeviceToken).not.toHaveBeenCalled();
  });

  it('does not register a device before a session exists (RF-13)', () => {
    const createDeviceTokenSync = jest.fn();

    render(<AppNavigator createDeviceTokenSync={createDeviceTokenSync as never} />);

    expect(createDeviceTokenSync).not.toHaveBeenCalled();
  });
});

describe('AppNavigator profile rehydration (GET /users/me)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    realtimeMock.__instances.length = 0;
    tokenStorageMock.getAccessToken.mockResolvedValue(null);
    tokenStorageMock.getRefreshToken.mockResolvedValue(null);
    tokenStorageMock.getUserId.mockResolvedValue(null);
    fetchCallHistoryMock.mockResolvedValue([]);
    fetchUserProfileMock.mockResolvedValue(PROFILE);
    profileCacheMock.loadCachedProfile.mockResolvedValue(null);
  });

  it('shows the assigned number after a plain sign-in, which never returns it', async () => {
    await signIn();

    await pressAndFlush('tab-profile');

    expect(screen.getByTestId('profile-virtual-number').props.children).toBe(PROFILE.telnyxNumber);
  });

  it('reads and re-primes the per-user cache under the session user id', async () => {
    await signIn();

    expect(fetchUserProfileMock).toHaveBeenCalledWith('access-token');
    expect(profileCacheMock.loadCachedProfile).toHaveBeenCalledWith(7);
    expect(profileCacheMock.saveCachedProfile).toHaveBeenCalledWith(PROFILE);
  });

  it('hydrates the cached number on boot before the network answers', async () => {
    tokenStorageMock.getAccessToken.mockResolvedValue('restored-token');
    tokenStorageMock.getRefreshToken.mockResolvedValue('restored-refresh');
    tokenStorageMock.getUserId.mockResolvedValue(7);
    profileCacheMock.loadCachedProfile.mockResolvedValue(PROFILE);
    fetchUserProfileMock.mockReturnValue(new Promise(() => undefined));

    render(<AppNavigator />);
    await act(async () => {});
    await pressAndFlush('tab-profile');

    expect(screen.getByTestId('profile-virtual-number').props.children).toBe(PROFILE.telnyxNumber);
  });

  it('keeps the cached number when the profile fetch fails', async () => {
    tokenStorageMock.getAccessToken.mockResolvedValue('restored-token');
    tokenStorageMock.getRefreshToken.mockResolvedValue('restored-refresh');
    tokenStorageMock.getUserId.mockResolvedValue(7);
    profileCacheMock.loadCachedProfile.mockResolvedValue(PROFILE);
    fetchUserProfileMock.mockRejectedValue(new Error('offline'));

    render(<AppNavigator />);
    await act(async () => {});
    await pressAndFlush('tab-profile');

    expect(screen.getByTestId('profile-virtual-number').props.children).toBe(PROFILE.telnyxNumber);
  });

  it('hydrates the name fields from the fetched profile', async () => {
    await signIn();

    await pressAndFlush('tab-profile');

    expect(screen.getByTestId('profile-name-input').props.value).toBe(PROFILE.firstName);
    expect(screen.getByTestId('profile-lastname-input').props.value).toBe(PROFILE.lastName);
  });
});

describe('AppNavigator unauthenticated guard (Spec 012)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    realtimeMock.__instances.length = 0;
    tokenStorageMock.getAccessToken.mockResolvedValue(null);
    tokenStorageMock.getRefreshToken.mockResolvedValue(null);
    tokenStorageMock.getUserId.mockResolvedValue(null);
    fetchCallHistoryMock.mockResolvedValue([]);
    fetchUserProfileMock.mockResolvedValue(PROFILE);
    profileCacheMock.loadCachedProfile.mockResolvedValue(null);
  });

  it('ends the session and returns to the initial screen on a 401', async () => {
    await signIn();
    expect(screen.getByTestId('call-history-list')).toBeTruthy();

    await act(async () => {
      clientMock.__triggerUnauthorized();
    });

    expect(screen.getByTestId('initial-login-button')).toBeTruthy();
    expect(tokenStorageMock.clearTokens).toHaveBeenCalled();
    expect(profileCacheMock.clearCachedProfile).toHaveBeenCalledWith(7);
  });

  it('ignores a 401 when no session is present (RF-6)', async () => {
    render(<AppNavigator />);
    await act(async () => {});

    await act(async () => {
      clientMock.__triggerUnauthorized();
    });

    expect(screen.getByTestId('initial-login-button')).toBeTruthy();
    expect(tokenStorageMock.clearTokens).not.toHaveBeenCalled();
  });
});

describe('AppNavigator sign-out (Spec 013)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    realtimeMock.__instances.length = 0;
    tokenStorageMock.getAccessToken.mockResolvedValue(null);
    tokenStorageMock.getRefreshToken.mockResolvedValue(null);
    tokenStorageMock.getUserId.mockResolvedValue(null);
    fetchCallHistoryMock.mockResolvedValue([]);
    fetchUserProfileMock.mockResolvedValue(PROFILE);
    profileCacheMock.loadCachedProfile.mockResolvedValue(null);
    signOutMock.mockResolvedValue(undefined);
  });

  it('revokes the session, clears local state, and returns to the initial screen (RF-4, RF-6, RF-7)', async () => {
    await signIn();
    await pressAndFlush('tab-profile');

    await pressAndFlush('profile-signout-button');
    await pressAndFlush('signout-confirm');

    expect(signOutMock).toHaveBeenCalledWith('refresh-token');
    expect(tokenStorageMock.clearTokens).toHaveBeenCalled();
    expect(profileCacheMock.clearCachedProfile).toHaveBeenCalledWith(7);
    expect(screen.getByTestId('initial-login-button')).toBeTruthy();
  });

  it('forgets the device push token when the session ends (RF-5)', async () => {
    await signIn();
    await pressAndFlush('tab-profile');

    await pressAndFlush('profile-signout-button');
    await pressAndFlush('signout-confirm');

    expect(deviceTokenMock.clearDeviceToken).toHaveBeenCalledWith('access-token');
  });

  it('still ends the session locally when the revocation fails (RF-9)', async () => {
    signOutMock.mockRejectedValue(new Error('offline'));
    await signIn();
    await pressAndFlush('tab-profile');

    await pressAndFlush('profile-signout-button');
    await pressAndFlush('signout-confirm');

    expect(screen.getByTestId('initial-login-button')).toBeTruthy();
    expect(tokenStorageMock.clearTokens).toHaveBeenCalled();
  });

  it('leaves the session intact when the confirmation is cancelled (RF-3, RF-10)', async () => {
    await signIn();
    await pressAndFlush('tab-profile');

    await pressAndFlush('profile-signout-button');
    await pressAndFlush('signout-cancel');

    expect(signOutMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('signout-dialog')).toBeNull();
    expect(screen.getByTestId('profile-name-input')).toBeTruthy();
  });
});

describe('AppNavigator session refresh (Spec 002 RF-5)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    realtimeMock.__instances.length = 0;
    tokenStorageMock.getAccessToken.mockResolvedValue(null);
    tokenStorageMock.getRefreshToken.mockResolvedValue(null);
    tokenStorageMock.getUserId.mockResolvedValue(null);
    fetchCallHistoryMock.mockResolvedValue([]);
    fetchUserProfileMock.mockResolvedValue(PROFILE);
    profileCacheMock.loadCachedProfile.mockResolvedValue(null);
  });

  it('adopts the rotated pair so later calls use the fresh token', async () => {
    await signIn();
    expect(screen.getByTestId('call-history-list')).toBeTruthy();

    await act(async () => {
      clientMock.__triggerSessionRefreshed({
        userId: 7,
        accessToken: 'rotated-token',
        refreshToken: 'rotated-refresh',
      });
    });

    // The history screen threads the session token into its fetch, so a call with
    // the rotated value is the observable effect of the navigator adopting it.
    expect(fetchCallHistoryMock).toHaveBeenCalledWith('rotated-token');
    expect(screen.getByTestId('call-history-list')).toBeTruthy();
  });

  it('ignores a rotation when no session is present', async () => {
    render(<AppNavigator />);
    await act(async () => {});

    await act(async () => {
      clientMock.__triggerSessionRefreshed({
        userId: 7,
        accessToken: 'rotated-token',
        refreshToken: 'rotated-refresh',
      });
    });

    expect(screen.getByTestId('initial-login-button')).toBeTruthy();
    expect(tokenStorageMock.clearTokens).not.toHaveBeenCalled();
  });
});
