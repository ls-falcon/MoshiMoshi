import {
  CallComfortAudioService,
  NO_ANSWER_AUDIO_ENV,
  RINGBACK_TONE_ENV,
} from './call-comfort-audio.service';

const CALL_ID = 'v3:comfort-1';
const TONE_URL = 'https://media.example.test/ringback.wav';
const NO_ANSWER_URL = 'https://media.example.test/no-answer.wav';

function harness(options: { toneUrl?: string | null; noAnswerUrl?: string | null } = {}) {
  const config = new Map<string, string | undefined>([
    [RINGBACK_TONE_ENV, options.toneUrl === undefined ? TONE_URL : options.toneUrl ?? undefined],
    [
      NO_ANSWER_AUDIO_ENV,
      options.noAnswerUrl === undefined ? NO_ANSWER_URL : options.noAnswerUrl ?? undefined,
    ],
  ]);
  const callControl = {
    startPlayback: jest.fn().mockResolvedValue(true),
    stopPlayback: jest.fn().mockResolvedValue(true),
  };

  const service = new CallComfortAudioService(
    { get: jest.fn((key: string) => config.get(key)) } as never,
    callControl as never,
  );

  return { service, callControl };
}

describe('CallComfortAudioService (Spec 008 RF-2)', () => {
  describe('ringback playback (RF-2)', () => {
    it('starts a looping playback of the configured tone', async () => {
      const { service, callControl } = harness();

      const started = await service.playRingbackTone(CALL_ID);

      expect(started).toBe(true);
      expect(callControl.startPlayback).toHaveBeenCalledWith(
        CALL_ID,
        expect.objectContaining({ audioUrl: TONE_URL, loop: 'infinity' }),
      );
    });

    it('does not play twice for the same call', async () => {
      const { service, callControl } = harness();

      await service.playRingbackTone(CALL_ID);
      await service.playRingbackTone(CALL_ID);

      expect(callControl.startPlayback).toHaveBeenCalledTimes(1);
    });

    it('reads the tone URL from configuration rather than hardcoding one', async () => {
      const { service, callControl } = harness({ toneUrl: 'https://other.test/tone.mp3' });

      await service.playRingbackTone(CALL_ID);

      expect(callControl.startPlayback).toHaveBeenCalledWith(
        CALL_ID,
        expect.objectContaining({ audioUrl: 'https://other.test/tone.mp3' }),
      );
    });

    it('skips playback when no tone URL is configured, without throwing', async () => {
      const { service, callControl } = harness({ toneUrl: null });

      const started = await service.playRingbackTone(CALL_ID);

      expect(started).toBe(false);
      expect(callControl.startPlayback).not.toHaveBeenCalled();
    });

    it('reports failure when Telnyx rejects the playback', async () => {
      const { service, callControl } = harness();
      callControl.startPlayback.mockResolvedValue(false);

      expect(await service.playRingbackTone(CALL_ID)).toBe(false);
      // A rejected start must not be remembered as playing, or a later stop
      // would be issued for audio that never began.
      expect(service.isPlaying(CALL_ID)).toBe(false);
    });
  });

  describe('no-answer playback (Spec 009 RF-8, RF-24)', () => {
    it('plays the configured goodbye asset once', async () => {
      const { service, callControl } = harness();

      expect(await service.playNoAnswerTone(CALL_ID)).toBe(true);
      expect(callControl.startPlayback).toHaveBeenCalledWith(
        CALL_ID,
        expect.objectContaining({ audioUrl: NO_ANSWER_URL, loop: 1 }),
      );
    });

    it('is untracked, so it never counts as ringback or needs stopping', async () => {
      const { service } = harness();

      await service.playNoAnswerTone(CALL_ID);

      expect(service.isPlaying(CALL_ID)).toBe(false);
      expect(service.playingCount).toBe(0);
    });

    it('skips playback when no goodbye asset is configured, without throwing', async () => {
      const { service, callControl } = harness({ noAnswerUrl: null });

      expect(await service.playNoAnswerTone(CALL_ID)).toBe(false);
      expect(callControl.startPlayback).not.toHaveBeenCalled();
    });

    it('reports failure when Telnyx rejects the playback', async () => {
      const { service, callControl } = harness();
      callControl.startPlayback.mockResolvedValue(false);

      expect(await service.playNoAnswerTone(CALL_ID)).toBe(false);
    });
  });

  describe('stopping playback (RF-2)', () => {
    it('stops playback when the user accepts', async () => {
      const { service, callControl } = harness();
      await service.playRingbackTone(CALL_ID);

      const stopped = await service.stopRingback(CALL_ID);

      expect(stopped).toBe(true);
      expect(callControl.stopPlayback).toHaveBeenCalledWith(CALL_ID);
      expect(service.isPlaying(CALL_ID)).toBe(false);
    });

    it('is safe to stop a call that was never playing', async () => {
      const { service, callControl } = harness();

      expect(await service.stopRingback('v3:unknown')).toBe(false);
      expect(callControl.stopPlayback).not.toHaveBeenCalled();
    });

    it('forgets a call after it stops so it can ring again', async () => {
      const { service, callControl } = harness();
      await service.playRingbackTone(CALL_ID);
      await service.stopRingback(CALL_ID);

      await service.playRingbackTone(CALL_ID);

      expect(callControl.startPlayback).toHaveBeenCalledTimes(2);
    });

    it('can stop everything on shutdown', async () => {
      const { service, callControl } = harness();
      await service.playRingbackTone('v3:a');
      await service.playRingbackTone('v3:b');

      await service.stopAll();

      expect(service.playingCount).toBe(0);
      expect(callControl.stopPlayback).toHaveBeenCalledTimes(2);
    });
  });

  describe('bookkeeping (RF-2)', () => {
    it('tracks how many calls are ringing', async () => {
      const { service } = harness();

      expect(service.playingCount).toBe(0);
      await service.playRingbackTone('v3:a');
      await service.playRingbackTone('v3:b');

      expect(service.playingCount).toBe(2);
    });

    it('never retains audio, only ids (RF-12 of the privacy posture)', async () => {
      const { service } = harness();

      await service.playRingbackTone(CALL_ID);

      expect(service.retainedBytes).toBe(0);
    });
  });
});