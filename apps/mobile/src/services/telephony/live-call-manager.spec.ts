import type { WebRtcCallManager } from './webrtc-call-manager';
import {
  liveCallManager,
  peekLiveCallManager,
  releaseLiveCallManager,
  resetLiveCallManagerForTests,
} from './live-call-manager';

/**
 * Spec 014, Spec 017: one Telnyx client per process.
 *
 * The live device log showed the failure this guards against: a second
 * `connect()` on the same credential reattaches the session and the gateway
 * sends `bye ... sipCode 502` for the leg that was still ringing.
 */

function managerStub(call: unknown = null) {
  return {
    call,
    release: jest.fn(async () => undefined),
  } as unknown as WebRtcCallManager & { release: jest.Mock };
}

describe('liveCallManager (Spec 014, Spec 017)', () => {
  beforeEach(() => {
    resetLiveCallManagerForTests();
  });

  it('builds one manager and returns it for every caller', () => {
    const manager = managerStub();
    const factory = jest.fn(() => manager);

    const first = liveCallManager('token-1', factory);
    const second = liveCallManager('token-1', factory);

    expect(first).toBe(manager);
    expect(second).toBe(manager);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(peekLiveCallManager()).toBe(manager);
  });

  it('never swaps the manager while a call is live', () => {
    const manager = managerStub({ callControlId: 'ctrl-1' });
    const factory = jest.fn(() => manager);

    liveCallManager('token-1', factory);
    const again = liveCallManager('token-2', factory);

    expect(again).toBe(manager);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(manager.release).not.toHaveBeenCalled();
  });

  it('replaces the registration when the token rotates while idle', () => {
    const first = managerStub();
    const second = managerStub();
    const factory = jest.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);

    liveCallManager('token-1', factory);
    const rotated = liveCallManager('token-2', factory);

    expect(rotated).toBe(second);
    expect(first.release).toHaveBeenCalledTimes(1);
  });

  it('releases and forgets the manager when the session ends', () => {
    const manager = managerStub();
    liveCallManager('token-1', jest.fn(() => manager));

    releaseLiveCallManager();

    expect(manager.release).toHaveBeenCalledTimes(1);
    expect(peekLiveCallManager()).toBeNull();
  });
});
