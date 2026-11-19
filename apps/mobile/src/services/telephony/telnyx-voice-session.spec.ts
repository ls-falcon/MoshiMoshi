const mockPost = jest.fn();

jest.mock('@telnyx/react-native-voice-sdk', () => ({ TelnyxRTC: jest.fn() }));

jest.mock('../../api/client', () => ({
  apiClient: {
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

// eslint-disable-next-line import/first -- must stay after the hoisted jest.mock
import {
  TelnyxSession,
  type TelnyxClientOptions,
  type TelnyxCall,
  type TelnyxRtcClient,
} from './telnyx-client';
// eslint-disable-next-line import/first -- must stay after the hoisted jest.mock
import { TelnyxVoiceSession } from './telnyx-voice-session';

const ACCESS_TOKEN = 'backend-access-token';
const EPHEMERAL_TOKEN = 'ephemeral-communication-token';
const LEG_ID = 'v3:device-leg-1';

/**
 * A call the backend dialled and the SDK delivered as a genuine inbound invite.
 * Spec 014: the device never places outbound calls, so this is the only leg
 * shape the session can ever see.
 */
class InboundInviteStub {
  id = 'invite-1';
  telnyxCallControlId: string | null = null;
  direction: 'inbound' | 'outbound' = 'inbound';
  state = 'ringing';
  hangup = jest.fn();
  mute = jest.fn();
  unmute = jest.fn();

  answer = jest.fn(() => {
    this.state = 'active';
    this.telnyxCallControlId = LEG_ID;
  });
}

class FakeTelnyxClient implements TelnyxRtcClient {
  /** The SDK's live call map: what `activeCalls` reports back to the session. */
  calls = new Map<string, TelnyxCall>();

  connect = jest.fn();
  disconnect = jest.fn();

  readonly media = {
    hangup: jest.fn(),
    mute: jest.fn(),
    unmute: jest.fn(),
  };

  /** When set, the backend-dialled invite lives in the SDK's call map. */
  invite: InboundInviteStub | null = null;

  private handlers: Record<string, ((...args: unknown[]) => void)[]> = {};

  on = jest.fn((event: string, handler: (...args: unknown[]) => void) => {
    (this.handlers[event] ??= []).push(handler);
  });

  emit(event: string, ...args: unknown[]): void {
    for (const handler of this.handlers[event] ?? []) {
      handler(...args);
    }
  }

  getActiveCalls(): TelnyxCall[] {
    const list = this.calls instanceof Map ? Array.from(this.calls.values()) : [];
    if (this.invite) {
      return [...list, this.invite];
    }
    return list;
  }
}

function resolvedEnvelope(): unknown {
  const grant: Record<string, unknown> = {
    token: EPHEMERAL_TOKEN,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    virtualNumber: '+18005550100',
  };
  return {
    data: { statusCode: 201, data: grant, message: 'ok' },
  };
}

function harness(accessToken: string | null = ACCESS_TOKEN) {
  const client = new FakeTelnyxClient();
  const options: TelnyxClientOptions[] = [];
  const session = new TelnyxSession({
    createClient: (clientOptions) => {
      options.push(clientOptions);
      return client;
    },
  });
  const voice = new TelnyxVoiceSession({
    getAccessToken: () => accessToken,
    session,
  });
  return { voice, client, session, options };
}

/** The inbound invite notification the SDK emits when a dial lands on us. */
function inboundInviteNotification(call: { id: string; answer: () => void }): unknown {
  return {
    type: 'callUpdate',
    call: { id: call.id, direction: 'inbound', state: 'connecting', answer: call.answer },
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('TelnyxVoiceSession (Spec 014 Task 3, backend-dialled device leg)', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockPost.mockResolvedValue(resolvedEnvelope());
  });

  it('registers before consent without waiting for or answering an invite', async () => {
    const { voice, client, options } = harness();
    client.invite = new InboundInviteStub();

    await voice.connect();

    expect(options[0]).toEqual({ login_token: EPHEMERAL_TOKEN });
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.invite?.answer).not.toHaveBeenCalled();
    expect(voice.getState().connectionState).toBe('connecting');

    await voice.acceptIncomingCall();

    expect(client.invite?.answer).toHaveBeenCalledTimes(1);
    expect(voice.getState().connectionState).toBe('connected');
  });

  it('exposes the answered leg and the ephemeral credential', async () => {
    const { voice, client } = harness();
    client.invite = new InboundInviteStub();

    await voice.connect();
    await voice.acceptIncomingCall();

    expect(voice.getLocalLegId()).toBe(LEG_ID);
    expect(voice.getEphemeralToken()).toBe(EPHEMERAL_TOKEN);
  });

  it('treats a successful SDK answer as connected even if no Call Control ID is exposed', async () => {
    const { voice, client } = harness();
    const invite = new InboundInviteStub();
    invite.answer.mockImplementation(async () => {
      invite.state = 'active';
      invite.telnyxCallControlId = null;
    });
    client.invite = invite;

    await voice.connect();
    await voice.acceptIncomingCall();

    expect(voice.getState().connectionState).toBe('connected');
    expect(voice.getLocalLegId()).toBeNull();
  });

  it('reports connected within the 2.0 s budget against fakes (RF-15)', async () => {
    const { voice, client } = harness();
    client.invite = new InboundInviteStub();

    const started = Date.now();
    await voice.connect();
    await voice.acceptIncomingCall();

    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('answers the invite only once across repeated connects (RF-13)', async () => {
    const { voice, client } = harness();
    client.invite = new InboundInviteStub();

    await voice.connect();
    await voice.connect();
    await voice.acceptIncomingCall();

    expect(client.invite?.answer).toHaveBeenCalledTimes(1);
  });

  it('never places an outbound leg', async () => {
    const { voice, client } = harness();
    client.invite = new InboundInviteStub();

    await voice.connect();
    await voice.acceptIncomingCall();

    expect(client.calls.size).toBe(0);
  });

  it('leaves no leg behind when there is no session (edge case)', async () => {
    const { voice, client } = harness(null);

    await expect(voice.connect()).rejects.toThrow();
    expect(client.invite).toBeNull();
    expect(voice.getLocalLegId()).toBeNull();
    expect(voice.getState().connectionState).toBe('idle');
  });

  it('keeps registration ready until the backend-dialled invite arrives', async () => {
    jest.useFakeTimers();
    try {
      const { voice, client } = harness();
      client.invite = null;

      await expect(voice.connect()).resolves.toBeUndefined();
      const pending = voice.acceptIncomingCall();
      pending.catch(() => undefined);
      await jest.advanceTimersByTimeAsync(12_600);

      await expect(pending).rejects.toThrow(/never arrived/);
      expect(voice.getLocalLegId()).toBeNull();
      expect(voice.getState().connectionState).toBe('idle');
    } finally {
      jest.useRealTimers();
    }
  });

  it('fails close when an invite is delivered but the answer is rejected', async () => {
    const { voice, client } = harness();
    const invite = new InboundInviteStub();
    invite.answer.mockImplementation(() => {
      throw new Error('SIP 486 Busy Here');
    });
    client.invite = invite;

    await voice.connect();
    await expect(voice.acceptIncomingCall()).rejects.toThrow();
    expect(voice.getLocalLegId()).toBeNull();
    expect(voice.getState().connectionState).toBe('idle');
  });

  it('answers the delivered invite from the notification path after consent', async () => {
    const { voice, client } = harness();
    const invite = new InboundInviteStub();
    client.invite = invite;

    await voice.connect();
    const connectPromise = voice.acceptIncomingCall();
    await flushMicrotasks();
    // The INVITE notification arrives while consent is waiting for the call;
    // the handler answers immediately instead of waiting for the next poll.
    client.emit('telnyx.notification', inboundInviteNotification(invite));

    await connectPromise;

    expect(invite.answer).toHaveBeenCalledTimes(1);
    expect(voice.getLocalLegId()).toBe(LEG_ID);
    expect(voice.getState().connectionState).toBe('connected');
  });

  it('answers each delivered invite only once even when notifications repeat (RF-13)', async () => {
    const { voice, client } = harness();
    const invite = new InboundInviteStub();
    client.invite = invite;

    await voice.connect();
    const connectPromise = voice.acceptIncomingCall();
    await flushMicrotasks();
    client.emit('telnyx.notification', inboundInviteNotification(invite));
    client.emit('telnyx.notification', inboundInviteNotification(invite));

    await connectPromise;

    expect(invite.answer).toHaveBeenCalledTimes(1);
  });

  it('never auto-answers an inbound call before user consent (RF-4)', async () => {
    const { voice, client } = harness();
    const invite = new InboundInviteStub();
    client.invite = invite;
    await voice.connect();

    client.emit('telnyx.notification', inboundInviteNotification(invite));

    expect(invite.answer).not.toHaveBeenCalled();
  });

  it('mutes and unmutes only the local track', async () => {
    const { voice, client } = harness();
    const invite = new InboundInviteStub();
    client.invite = invite;

    await voice.connect();
    await voice.acceptIncomingCall();
    expect(voice.getState().localTracksEnabled).toBe(true);

    await voice.setLocalAudioEnabled(false);
    expect(invite.mute).toHaveBeenCalledTimes(1);
    expect(voice.getState().localTracksEnabled).toBe(false);

    await voice.setLocalAudioEnabled(true);
    expect(invite.unmute).toHaveBeenCalledTimes(1);
    expect(voice.getState().localTracksEnabled).toBe(true);
  });

  it('hangs up the leg and releases the session on disconnect', async () => {
    const { voice, client } = harness();
    const invite = new InboundInviteStub();
    client.invite = invite;
    await voice.connect();
    await voice.acceptIncomingCall();

    await voice.disconnect();

    expect(invite.hangup).toHaveBeenCalledTimes(1);
    expect(client.disconnect).toHaveBeenCalledTimes(1);
    expect(voice.getLocalLegId()).toBeNull();
    expect(voice.getState().connectionState).toBe('disconnected');
  });

  it('reports a refused microphone change when no call is adopted', async () => {
    const { voice } = harness();

    await expect(voice.setLocalAudioEnabled(false)).resolves.toBe(false);
    expect(voice.getState().localTracksEnabled).toBe(true);
  });

  it('routes a peer hangup to the caller-ended handler (RF-9)', async () => {
    const { voice, client } = harness();
    client.invite = new InboundInviteStub();
    const onRemoteEnded = jest.fn();
    voice.onRemoteEnded(onRemoteEnded);
    await voice.connect();
    await voice.acceptIncomingCall();

    client.emit('telnyx.notification', { call: { state: 'ended' } });

    expect(onRemoteEnded).toHaveBeenCalledTimes(1);
    expect(voice.getState().connectionState).toBe('disconnected');
  });

  it('routes a dropped media path to the network handler (RF-14)', async () => {
    const { voice, client } = harness();
    client.invite = new InboundInviteStub();
    const onNetworkDropped = jest.fn();
    voice.onNetworkDropped(onNetworkDropped);
    await voice.connect();
    await voice.acceptIncomingCall();

    client.emit('telnyx.notification', { call: { state: 'dropped' } });

    expect(onNetworkDropped).toHaveBeenCalledTimes(1);
  });

  it('treats the SDK stateChanged event as a remote hangup', async () => {
    const { voice, client } = harness();
    client.invite = new InboundInviteStub();
    const onRemoteEnded = jest.fn();
    voice.onRemoteEnded(onRemoteEnded);
    await voice.connect();
    await voice.acceptIncomingCall();

    client.emit('telnyx.call.stateChanged', { callId: 'invite-1' }, 'ended');

    expect(onRemoteEnded).toHaveBeenCalledTimes(1);
    expect(voice.getState().connectionState).toBe('disconnected');
  });  it('ignores notifications without a call state', async () => {
    const { voice, client } = harness();
    client.invite = new InboundInviteStub();
    const onRemoteEnded = jest.fn();
    voice.onRemoteEnded(onRemoteEnded);
    await voice.connect();

    client.emit('telnyx.notification', { type: 'somethingElse' });

    expect(onRemoteEnded).not.toHaveBeenCalled();
  });

  it('adopts a leg Telnyx labels as outbound (the backend dialled it to us)', async () => {
    const { voice, client } = harness();
    const invite = new InboundInviteStub();
    // Observed on a live device leg: `display_direction: 'outbound'`, because the
    // cloud placed the call towards the device.
    invite.direction = 'outbound';
    client.invite = invite;

    await voice.connect();
    await voice.acceptIncomingCall();

    expect(invite.answer).toHaveBeenCalledTimes(1);
    expect(voice.getState().connectionState).toBe('connected');
  });

  it('does not let an earlier call ending tear down the live one', async () => {
    const { voice, client } = harness();
    client.invite = new InboundInviteStub();
    const onRemoteEnded = jest.fn();
    voice.onRemoteEnded(onRemoteEnded);
    await voice.connect();
    await voice.acceptIncomingCall();

    // A stale invite from a previous attempt ends while this call is live.
    client.emit('telnyx.notification', { call: { id: 'previous-call', state: 'ended' } });

    expect(onRemoteEnded).not.toHaveBeenCalled();
    expect(voice.getState().connectionState).toBe('connected');
  });

  it('ends a live call when the SDK socket drops (RF-14)', async () => {
    const { voice, client } = harness();
    client.invite = new InboundInviteStub();
    const onNetworkDropped = jest.fn();
    voice.onNetworkDropped(onNetworkDropped);
    await voice.connect();
    await voice.acceptIncomingCall();

    client.emit('telnyx.client.error', new Error('Software caused connection abort'));

    expect(onNetworkDropped).toHaveBeenCalledTimes(1);
    expect(voice.getState().connectionState).toBe('disconnected');
  });

  it('goes idle when the socket drops with no call in progress', async () => {
    const { voice, client } = harness();
    const onNetworkDropped = jest.fn();
    voice.onNetworkDropped(onNetworkDropped);
    await voice.connect();

    client.emit('telnyx.client.error', new Error('Software caused connection abort'));

    expect(onNetworkDropped).not.toHaveBeenCalled();
    expect(voice.getState().connectionState).toBe('idle');
  });

  it('ignores an ended notification that arrives before any call is adopted', async () => {    const { voice, client } = harness();
    client.invite = new InboundInviteStub();
    const onRemoteEnded = jest.fn();
    voice.onRemoteEnded(onRemoteEnded);
    await voice.connect();

    client.emit('telnyx.notification', { call: { id: 'previous-call', state: 'ended' } });

    expect(onRemoteEnded).not.toHaveBeenCalled();
    // The ringing invite is still there to be answered.
    await voice.acceptIncomingCall();
    expect(voice.getState().connectionState).toBe('connected');
  });
});
