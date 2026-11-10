/**
 * The single Call Control double for the telephony e2e suites.
 *
 * Each suite used to declare its own partial fake with only the methods it
 * expected to be called. Any method production code called but the fake did not
 * implement threw a `TypeError`, which `TelephonyWebhookController` catches,
 * logs and acknowledges as `outcome: "error"`. The assertions still passed —
 * they concern state written before the throw — so the suite stayed green while
 * printing `Failed to ingest call.initiated ... startTranscription is not a
 * function`, and the branch it claimed to cover never ran.
 *
 * One double with every method the service exposes removes that failure mode:
 * a new call from production code compiles against this class or fails loudly
 * here, instead of being swallowed at runtime and buried in the logs. The
 * recording arrays keep the per-suite assertions working, with getters for the
 * two names different suites already use.
 */
export interface PlaybackRecord {
  callControlId: string;
  url: string;
  loop?: string | number;
}

export class FakeCallControl {
  readonly answers: string[] = [];
  readonly rejects: Array<{ callControlId: string; cause: string }> = [];
  readonly hangups: string[] = [];
  readonly streams: string[] = [];
  readonly playbacks: PlaybackRecord[] = [];
  readonly stopped: string[] = [];
  readonly dials: Array<{ connectionId: string; to: string; from?: string }> = [];
  readonly bridges: Array<{ callControlId: string; destination: string }> = [];
  readonly spoken: string[] = [];
  readonly stoppedSpeaking: string[] = [];
  readonly recordings: string[] = [];
  readonly transcriptions: string[] = [];
  readonly deletedRecordings: string[] = [];

  /**
   * What `dialSipEndpoint` returns. A suite that needs the failure path sets it
   * to `null`; the sentinel keeps the success path working without every suite
   * inventing a leg id.
   */
  dialResult: string | null = 'v3:fake-device-leg';

  /** Two suites read `spokenText`; two read `spoken`. */
  get spokenText(): string[] {
    return this.spoken;
  }

  /** The inbound suite reads `rejections`. */
  get rejections(): Array<{ callControlId: string; cause: string }> {
    return this.rejects;
  }

  /** Legs with a ringback, for the suite that asserts ids rather than URLs. */
  get playbackLegs(): string[] {
    return this.playbacks.map((playback) => playback.callControlId);
  }

  async rejectCall(callControlId: string, cause: string): Promise<boolean> {
    this.rejects.push({ callControlId, cause });
    return true;
  }

  async answerCall(callControlId: string): Promise<boolean> {
    this.answers.push(callControlId);
    return true;
  }

  async hangupCall(callControlId: string): Promise<boolean> {
    this.hangups.push(callControlId);
    return true;
  }

  async startStreaming(callControlId: string): Promise<boolean> {
    this.streams.push(callControlId);
    return true;
  }

  async startPlayback(
    callControlId: string,
    options: { audioUrl: string; loop?: string | number },
  ): Promise<boolean> {
    const record: PlaybackRecord = { callControlId, url: options.audioUrl };
    // Only set when present: `toEqual` distinguishes a missing key from one
    // holding `undefined` when a suite compares whole records.
    if (options.loop !== undefined) {
      record.loop = options.loop;
    }
    this.playbacks.push(record);
    return true;
  }

  async stopPlayback(callControlId: string): Promise<boolean> {
    this.stopped.push(callControlId);
    return true;
  }

  async dialSipEndpoint(
    connectionId: string,
    to: string,
    from?: string,
  ): Promise<string | null> {
    this.dials.push({ connectionId, to, from });
    return this.dialResult;
  }

  async bridgeCall(callControlId: string, destination: string): Promise<boolean> {
    this.bridges.push({ callControlId, destination });
    return true;
  }

  async speak(callControlId: string, text: string, _options?: unknown): Promise<boolean> {
    this.spoken.push(`${callControlId}:${text}`);
    return true;
  }

  async stopSpeaking(callControlId: string): Promise<boolean> {
    this.stoppedSpeaking.push(callControlId);
    return true;
  }

  async startTranscription(
    callControlId: string,
    _options?: unknown,
  ): Promise<boolean> {
    this.transcriptions.push(callControlId);
    return true;
  }

  async stopTranscription(_callControlId: string): Promise<boolean> {
    return true;
  }

  async startRecording(callControlId: string): Promise<boolean> {
    this.recordings.push(callControlId);
    return true;
  }

  async stopRecording(_callControlId: string): Promise<boolean> {
    return true;
  }

  async deleteRecording(recordingId: string): Promise<boolean> {
    this.deletedRecordings.push(recordingId);
    return true;
  }
}
