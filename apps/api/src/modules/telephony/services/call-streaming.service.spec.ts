import type { TelnyxCallControlService } from './telnyx-call-control.service';
import {
  CALL_FRAME_EVENT,
  CALL_STREAM_ENDED_EVENT,
  CALL_STREAM_STARTED_EVENT,
  CallStreamingService,
} from './call-streaming.service';

const CALL_CONTROL_ID = 'v3:stream-1';
const STREAM_URL = 'wss://api.moshimoshi.test/telephony/media';
const CONFIG: Record<string, string> = { MEDIA_STREAM_URL: STREAM_URL };

/** Minimal stand-in for a Telnyx media WebSocket. */
class FakeMediaSocket {
  readonly sent: string[] = [];
  private handler: ((data: Buffer | string) => void) | null = null;
  closed = false;

  send(payload: string): void {
    this.sent.push(payload);
  }

  onMessage(handler: (data: Buffer | string) => void): void {
    this.handler = handler;
  }

  close(): void {
    this.closed = true;
  }

  /** Simulates Telnyx pushing a media chunk down the socket. */
  push(data: Buffer | string): void {
    this.handler?.(data);
  }
}

function makeService(): {
  service: CallStreamingService;
  callControl: { answerCall: jest.Mock; startStreaming: jest.Mock; hangupCall: jest.Mock };
} {
  // `true`, not `undefined`: TelnyxCallControlService reports success as a
  // boolean and the service stops the sequence on a falsy result.
  const callControl = {
    answerCall: jest.fn().mockResolvedValue(true),
    startStreaming: jest.fn().mockResolvedValue(true),
    hangupCall: jest.fn().mockResolvedValue(true),
  };
  const service = new CallStreamingService(
    { get: jest.fn((key: string) => CONFIG[key]) } as never,
    callControl as unknown as TelnyxCallControlService,
  );
  return { service, callControl };
}

describe('CallStreamingService (Spec 005 RF-1, RF-11, RF-12)', () => {
  let service: CallStreamingService;
  let callControl: { answerCall: jest.Mock; startStreaming: jest.Mock; hangupCall: jest.Mock };

  beforeEach(() => {
    ({ service, callControl } = makeService());
  });

  afterEach(async () => {
    await service.disposeAll();
  });

  it('answers the call then starts the media stream (RF-1)', async () => {
    await service.answerAndStream(CALL_CONTROL_ID, STREAM_URL);

    expect(callControl.answerCall).toHaveBeenCalledWith(CALL_CONTROL_ID);
    expect(callControl.startStreaming).toHaveBeenCalledWith(CALL_CONTROL_ID, STREAM_URL);
    // Answer must precede streaming: a stream on an unanswered call is rejected.
    expect(callControl.answerCall.mock.invocationCallOrder[0]).toBeLessThan(
      callControl.startStreaming.mock.invocationCallOrder[0],
    );
  });

  it('emits a started event so the VAD gate can arm itself (RF-1, RF-11)', async () => {
    const started = jest.fn();
    service.on(CALL_STREAM_STARTED_EVENT, started);

    await service.answerAndStream(CALL_CONTROL_ID, STREAM_URL);

    // Second argument is the optional call identity, which lets the gate arm
    // synchronously instead of racing the first media frames.
    expect(started).toHaveBeenCalledWith(CALL_CONTROL_ID, undefined);
  });

  it('forwards the call identity so the gate can arm without a lookup (RF-1)', async () => {
    const started = jest.fn();
    service.on(CALL_STREAM_STARTED_EVENT, started);
    const identity = { userId: 7, callId: 42 };

    await service.answerAndStream(CALL_CONTROL_ID, STREAM_URL, identity);

    expect(started).toHaveBeenCalledWith(CALL_CONTROL_ID, identity);
  });

  it('delivers raw audio chunks to listeners as frame events (RF-1)', async () => {
    const frames: Buffer[] = [];
    service.on(CALL_FRAME_EVENT, (callControlId: string, frame: Buffer) => {
      frames.push(frame);
    });

    await service.answerAndStream(CALL_CONTROL_ID, STREAM_URL);
    const socket = new FakeMediaSocket();
    service.attachSocket(CALL_CONTROL_ID, socket);

    socket.push(Buffer.from([1, 2, 3]));

    expect(frames).toEqual([Buffer.from([1, 2, 3])]);
  });

  it('treats a dropped or empty media stream as silence, not an error (RF-7)', async () => {
    const frames: Buffer[] = [];
    service.on(CALL_FRAME_EVENT, (_id: string, frame: Buffer) => frames.push(frame));

    await service.answerAndStream(CALL_CONTROL_ID, STREAM_URL);
    const socket = new FakeMediaSocket();
    service.attachSocket(CALL_CONTROL_ID, socket);

    socket.push(Buffer.alloc(0));

    expect(frames).toHaveLength(1);
    expect(frames[0].length).toBe(0);
  });

  it('releases the session and its buffer on end, emitting ended (RF-12)', async () => {
    await service.answerAndStream(CALL_CONTROL_ID, STREAM_URL);
    const socket = new FakeMediaSocket();
    service.attachSocket(CALL_CONTROL_ID, socket);
    const ended = jest.fn();
    service.on(CALL_STREAM_ENDED_EVENT, ended);

    await service.endSession(CALL_CONTROL_ID, 'hangup');

    expect(ended).toHaveBeenCalledWith(CALL_CONTROL_ID, 'hangup');
    expect(service.activeSessionCount).toBe(0);
    expect(socket.closed).toBe(true);
  });

  it('forgets a session so its audio is not retained (RF-12)', async () => {
    await service.answerAndStream(CALL_CONTROL_ID, STREAM_URL);
    service.attachSocket(CALL_CONTROL_ID, new FakeMediaSocket());

    await service.endSession(CALL_CONTROL_ID, 'hangup');

    expect(service.hasSession(CALL_CONTROL_ID)).toBe(false);
    expect(service.retainedFrameBytes).toBe(0);
  });

  it('tracks sessions independently (RF-9)', async () => {
    await service.answerAndStream('v3:a', STREAM_URL);
    await service.answerAndStream('v3:b', STREAM_URL);

    expect(service.activeSessionCount).toBe(2);

    await service.endSession('v3:a', 'hangup');

    expect(service.hasSession('v3:a')).toBe(false);
    expect(service.hasSession('v3:b')).toBe(true);
  });

  it('is idempotent when the same call is answered twice (RF-7)', async () => {
    await service.answerAndStream(CALL_CONTROL_ID, STREAM_URL);
    await service.answerAndStream(CALL_CONTROL_ID, STREAM_URL);

    expect(callControl.answerCall).toHaveBeenCalledTimes(1);
    expect(service.activeSessionCount).toBe(1);
  });

  it('drops frames for a session that was never started (RF-7)', async () => {
    const frames: Buffer[] = [];
    service.on(CALL_FRAME_EVENT, (_id: string, frame: Buffer) => frames.push(frame));
    const socket = new FakeMediaSocket();

    service.attachSocket('v3:unknown', socket);
    socket.push(Buffer.from([9]));

    expect(frames).toHaveLength(0);
  });

  it('ends every session on shutdown so nothing leaks (RF-12)', async () => {
    await service.answerAndStream('v3:a', STREAM_URL);
    await service.answerAndStream('v3:b', STREAM_URL);
    const sockets = [new FakeMediaSocket(), new FakeMediaSocket()];
    service.attachSocket('v3:a', sockets[0]);
    service.attachSocket('v3:b', sockets[1]);

    await service.disposeAll();

    expect(service.activeSessionCount).toBe(0);
    expect(sockets.every((socket) => socket.closed)).toBe(true);
  });
});
