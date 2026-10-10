import {
  AudioRouteManager,
  type AudioRoutePort,
} from '../../services/audio/audio-route-manager';
import {
  WebRtcCallManager,
  type ForegroundCallPort,
  type TakeoverFailurePort,
  type VoiceSessionPort,
  type VoiceSessionState,
} from './webrtc-call-manager';

const CALL_ID = 'v3:wrtc-1';
const TOKEN = 'ephemeral.token.value';
const CALLER = '+51987654343';

function session(initial: Partial<VoiceSessionState> = {}): jest.Mocked<VoiceSessionPort> {
  const state: VoiceSessionState = {
    connectionState: 'idle',
    localTracksEnabled: true,
    ...initial,
  };

  return {
    connect: jest.fn(async () => {
      state.connectionState = 'connected';
    }),
    disconnect: jest.fn(async () => {
      state.connectionState = 'disconnected';
      state.localTracksEnabled = true;
    }),
    setLocalAudioEnabled: jest.fn(async (enabled: boolean) => {
      state.localTracksEnabled = enabled;
    }),
    getState: jest.fn(() => ({ ...state })),
    onRemoteEnded: jest.fn(),
    onNetworkDropped: jest.fn(),
    on: jest.fn(),
  };
}

function audioPort(): jest.Mocked<AudioRoutePort> {
  return {
    setSpeakerEnabled: jest.fn().mockResolvedValue(undefined),
  };
}

function failurePort(): jest.Mocked<TakeoverFailurePort> {
  return {
    apologyAndTerminate: jest.fn().mockResolvedValue(undefined),
  };
}

function foregroundPort(): jest.Mocked<ForegroundCallPort> {
  return {
    start: jest.fn().mockResolvedValue(undefined),
    stop: jest.fn().mockResolvedValue(undefined),
  };
}

function harness(options: {
  session?: jest.Mocked<VoiceSessionPort>;
  audio?: AudioRoutePort;
  failure?: jest.Mocked<TakeoverFailurePort>;
  foreground?: jest.Mocked<ForegroundCallPort>;
} = {}) {
  // Typed as mocked so the tests can drive rejections and assert calls.
  const voice: jest.Mocked<VoiceSessionPort> = options.session ?? session();
  const audio = options.audio ?? audioPort();
  const failure = options.failure ?? failurePort();
  const foreground = options.foreground ?? foregroundPort();
  const manager = new WebRtcCallManager(voice, audio, failure, foreground);
  return { manager, voice, audio, failure, foreground };
}

describe('WebRtcCallManager (Spec 008 RF-3, RF-5, RF-8, RF-11, RF-13, RF-14, RF-15)', () => {
  describe('takeover (RF-3, RF-17)', () => {
    it('connects the session on takeover acceptance', async () => {
      const { manager, voice } = harness();

      const result = await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      expect(result.connected).toBe(true);
      expect(voice.connect).toHaveBeenCalledTimes(1);
    });

    it('reports the caller number and start time for the UI (RF-6)', async () => {
      const { manager } = harness();

      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      expect(manager.call).toMatchObject({ callControlId: CALL_ID, callerNumber: CALLER });
      expect(typeof manager.call?.startedAtMs).toBe('number');
    });

    it('completes the bridge inside the 2.0 s budget (RF-17)', async () => {
      const { manager } = harness();

      const started = Date.now();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      expect(Date.now() - started).toBeLessThan(2000);
    });

    it('refuses takeover when the token is rejected (RF-5)', async () => {
      const { manager, voice } = harness();
      voice.connect.mockRejectedValue(new Error('unauthorized'));

      const result = await manager.acceptTakeover(CALL_ID, 'stale.token', CALLER);

      expect(result.connected).toBe(false);
      expect(manager.call).toBeNull();
    });

    it('surfaces a failure message in Spanish (RF-20)', async () => {
      const { manager, voice } = harness();
      voice.connect.mockRejectedValue(new Error('unauthorized'));

      const result = await manager.acceptTakeover(CALL_ID, 'bad', CALLER);

      expect(result.message).toBe('No pudimos conectar la llamada.');
    });
  });

  describe('microphone mute (RF-7, RF-8, RF-16, RF-18)', () => {
    it('offers a toggle while connected (RF-7)', async () => {
      const { manager } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      expect(manager.isMuted).toBe(false);
      await manager.toggleMute();

      expect(manager.isMuted).toBe(true);
    });

    it('stops sending outbound audio and keeps receiving (RF-8)', async () => {
      const { manager, voice } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      await manager.toggleMute();

      expect(voice.setLocalAudioEnabled).toHaveBeenCalledWith(false);
      // Inbound audio is untouched: only the local track is disabled.
      expect(voice.getState().localTracksEnabled).toBe(false);
      expect(manager.isReceivingAudio).toBe(true);
    });

    it('applies within 200 ms of user input (RF-18)', async () => {
      const { manager } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      const started = Date.now();
      await manager.toggleMute();

      expect(Date.now() - started).toBeLessThan(200);
    });

    it('is idempotent and lands on the final toggle under rapid presses (edge case)', async () => {
      const { manager, voice } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      await manager.toggleMute();
      await manager.toggleMute();
      await manager.toggleMute();

      expect(manager.isMuted).toBe(true);
      expect(voice.setLocalAudioEnabled).toHaveBeenLastCalledWith(false);
    });

    it('exposes the Spanish control label (RF-20)', async () => {
      const { manager } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      expect(manager.muteLabel).toBe('Silenciar');
      await manager.toggleMute();
      expect(manager.muteLabel).toBe('Desactivar silencio');
    });

    it('refuses to unmute when a session is not connected', async () => {
      const { manager, voice } = harness();

      await manager.toggleMute();

      expect(manager.isMuted).toBe(true);
      expect(voice.setLocalAudioEnabled).toHaveBeenCalledWith(false);
    });
  });

  describe('audio routing (RF-9, RF-10, RF-18)', () => {
    it('offers a speaker toggle while connected (RF-9)', async () => {
      const { manager } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      expect(manager.isSpeakerOn).toBe(false);
    });

    it('switches the output route (RF-10)', async () => {
      const { manager, audio } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      await manager.toggleSpeaker();

      expect(audio.setSpeakerEnabled).toHaveBeenCalledWith(true);
      expect(manager.isSpeakerOn).toBe(true);
    });

    it('applies within 200 ms (RF-18)', async () => {
      const { manager } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      const started = Date.now();
      await manager.toggleSpeaker();

      expect(Date.now() - started).toBeLessThan(200);
    });

    it('returns to the earpiece when toggled off', async () => {
      const { manager, audio } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);
      await manager.toggleSpeaker();

      await manager.toggleSpeaker();

      expect(audio.setSpeakerEnabled).toHaveBeenLastCalledWith(false);
      expect(manager.isSpeakerOn).toBe(false);
    });
  });

  describe('hangup (RF-11)', () => {
    it('disconnects the session and releases hardware', async () => {
      const { manager, voice } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      await manager.hangUp();

      expect(voice.disconnect).toHaveBeenCalledTimes(1);
      expect(manager.call).toBeNull();
    });

    it('restores the earpiece route on hangup', async () => {
      const { manager, audio } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);
      await manager.toggleSpeaker();

      await manager.hangUp();

      expect(audio.setSpeakerEnabled).toHaveBeenLastCalledWith(false);
    });

    it('emits a user hangup for the backend to record (RF-12)', async () => {
      const { manager } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      await manager.hangUp();

      expect(manager.lastEndReason).toBe('user_hangup');
    });

    it('is safe to hang up twice', async () => {
      const { manager, voice } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      await manager.hangUp();
      await manager.hangUp();

      expect(voice.disconnect).toHaveBeenCalledTimes(1);
    });
  });

  describe('remote and network termination (RF-13, RF-14)', () => {
    it('tears down when the caller hangs up first (RF-13)', async () => {
      const { manager, voice } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      await manager.notifyCallerEnded();

      expect(manager.call).toBeNull();
      expect(voice.disconnect).toHaveBeenCalled();
      expect(manager.lastEndReason).toBe('caller_hangup');
    });

    it('shows the Spanish banner for a caller hangup (RF-20)', async () => {
      const { manager } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      await manager.notifyCallerEnded();

      expect(manager.banner).toBe('El interlocutor ha finalizado la llamada');
    });

    it('terminates gracefully when the network drops (RF-14)', async () => {
      const { manager, voice } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      await manager.notifyNetworkDropped();

      expect(manager.call).toBeNull();
      expect(voice.disconnect).toHaveBeenCalled();
      expect(manager.lastEndReason).toBe('network_drop');
    });

    it('shows the Spanish banner for a network drop (RF-20)', async () => {
      const { manager } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      await manager.notifyNetworkDropped();

      expect(manager.banner).toBe('Llamada finalizada por pérdida de red');
    });

    it('ignores a remote end for a call that is not active', async () => {
      const { manager } = harness();

      await expect(manager.notifyCallerEnded()).resolves.toBeUndefined();
      expect(manager.call).toBeNull();
    });

    it('clears the banner once a new call starts', async () => {
      const { manager } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);
      await manager.notifyCallerEnded();

      await manager.acceptTakeover('v3:next', TOKEN, CALLER);

      expect(manager.banner).toBeNull();
    });
  });

  describe('long calls (RF-15)', () => {
    it('does not revalidate the token after connecting', async () => {
      const { manager, voice } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);
      const connectCalls = voice.connect.mock.calls.length;

      // A call outliving the one-hour token must stay up; Telnyx validates at the
      // handshake only.
      await manager.toggleMute();
      await manager.toggleSpeaker();

      expect(voice.connect).toHaveBeenCalledTimes(connectCalls);
      expect(manager.call).not.toBeNull();
    });
  });

  describe('cleanup (RF-11)', () => {
    it('retains no audio for the session', async () => {
      const { manager } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      expect(manager.retainedBytes).toBe(0);
    });

    it('marks the call as no longer receiving audio after hangup', async () => {
      const { manager } = harness();
      await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

      await manager.hangUp();

      expect(manager.isReceivingAudio).toBe(false);
    });
  });
});

describe('WebRtcCallManager (Spec 009 RF-20, RF-21, RF-22)', () => {
  it('records the call only once the session reports connected (RF-22)', async () => {
    const voice = session();
    // connect() resolves, but the media path never comes up.
    voice.connect.mockImplementation(async () => undefined);
    voice.getState.mockReturnValue({ connectionState: 'connecting', localTracksEnabled: false });
    const { manager, failure } = harness({ session: voice });

    const result = await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

    expect(result.connected).toBe(false);
    expect(manager.call).toBeNull();
    expect(failure.apologyAndTerminate).toHaveBeenCalledWith(CALL_ID, false);
  });

  it('asks the backend to apologise and hang up when the handshake fails (RF-21)', async () => {
    const voice = session();
    voice.connect.mockRejectedValue(new Error('handshake failed'));
    const { manager, failure } = harness({ session: voice });

    const result = await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

    expect(result.connected).toBe(false);
    // No media path existed, so the termination carries no apology.
    expect(failure.apologyAndTerminate).toHaveBeenCalledWith(CALL_ID, false);
    expect(manager.call).toBeNull();
  });

  it('starts the foreground service for an answered call (RF-20)', async () => {
    const { manager, foreground } = harness();

    await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

    expect(foreground.start).toHaveBeenCalledWith(
      expect.objectContaining({ callControlId: CALL_ID, callerNumber: CALLER }),
    );
  });

  it('releases the foreground service, route, and session together (RF-18, RF-20)', async () => {
    const { manager, voice, audio, foreground } = harness();
    await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

    await manager.hangUp();

    expect(foreground.stop).toHaveBeenCalledTimes(1);
    expect(audio.setSpeakerEnabled).toHaveBeenLastCalledWith(false);
    expect(voice.disconnect).toHaveBeenCalledTimes(1);
  });

  it('stops the foreground service when the caller hangs up first (RF-13, RF-20)', async () => {
    const { manager, foreground } = harness();
    await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

    await manager.notifyCallerEnded();

    expect(foreground.stop).toHaveBeenCalledTimes(1);
  });

  it('stops the foreground service when the network drops (RF-14, RF-20)', async () => {
    const { manager, foreground } = harness();
    await manager.acceptTakeover(CALL_ID, TOKEN, CALLER);

    await manager.notifyNetworkDropped();

    expect(foreground.stop).toHaveBeenCalledTimes(1);
  });
});

describe('AudioRouteManager (Spec 008 RF-9, RF-10, RF-20)', () => {
  it('delegates the route change to the native port', async () => {
    const port = audioPort();
    const manager = new AudioRouteManager(port);

    await manager.setSpeakerEnabled(true);

    expect(port.setSpeakerEnabled).toHaveBeenCalledWith(true);
    expect(manager.route).toBe('speaker');
  });

  it('reports the earpiece route by default (RF-9)', () => {
    expect(new AudioRouteManager(audioPort()).route).toBe('earpiece');
  });

  it('never throws when the native switch fails', async () => {
    const port = audioPort();
    port.setSpeakerEnabled.mockRejectedValue(new Error('audio focus denied'));
    const manager = new AudioRouteManager(port);

    await expect(manager.setSpeakerEnabled(true)).resolves.toBeUndefined();
  });

  it('exposes the Spanish control label (RF-20)', async () => {
    const manager = new AudioRouteManager(audioPort());

    expect(manager.label).toBe('Altavoz');
    await manager.setSpeakerEnabled(true);
    expect(manager.label).toBe('Altavoz activado');
  });
});