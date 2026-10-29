import type { ActiveCallTakeoverPayload } from '../../modules/telecom/call-intent';
import type { TelecomCallEventListener } from '../../modules/telecom/telecom-call-port';
import { runBackgroundDirectRing } from './background-direct-ring';
import type { DirectRingBackgroundDeps } from './background-direct-ring';

const CALL_ID = 'v3:direct-1';

const OFFER: ActiveCallTakeoverPayload = {
  callControlId: CALL_ID,
  callerNumber: '+51987654321',
  startedAtMs: 1_700_000_000_000,
};

function harness() {
  const listeners = new Map<string, TelecomCallEventListener>();
  const deps: DirectRingBackgroundDeps = {
    beginRegistration: jest.fn().mockResolvedValue(undefined),
    endRegistration: jest.fn().mockResolvedValue(undefined),
    telecom: {
      addListener: jest.fn((event, listener) => {
        listeners.set(event, listener);
        return () => listeners.delete(event);
      }),
    },
    reportAnswered: jest.fn().mockResolvedValue(undefined),
    reportDeclined: jest.fn().mockResolvedValue(undefined),
    timeoutMs: 1_000,
  };

  return { deps, listeners };
}

/** Lets the registration promise settle so the listeners are attached. */
async function flush(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

describe('background direct ring (Spec 017 RF-2)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('registers before the cloud dials the leg', async () => {
    const { deps } = harness();

    const pending = runBackgroundDirectRing(OFFER, deps);

    expect(deps.beginRegistration).toHaveBeenCalledWith(OFFER);
    await expect(pending).resolves.toBe('expired');
    expect(deps.endRegistration).toHaveBeenCalledTimes(1);
  });

  it('reports an accept and releases the registration', async () => {
    const { deps, listeners } = harness();

    const pending = runBackgroundDirectRing(OFFER, deps);
    await flush();
    listeners.get('answered')?.({ callControlId: CALL_ID });

    await expect(pending).resolves.toBe('answered');
    expect(deps.reportAnswered).toHaveBeenCalledWith(CALL_ID);
    // The call is live, so the registration must survive the task: tearing it down
    // would drop the leg the foreground app is about to take over.
    expect(deps.endRegistration).not.toHaveBeenCalled();
  });

  it('reports a decline so the caller reaches the mailbox (RF-7)', async () => {
    const { deps, listeners } = harness();

    const pending = runBackgroundDirectRing(OFFER, deps);
    await flush();
    listeners.get('declined')?.({ callControlId: CALL_ID });

    await expect(pending).resolves.toBe('declined');
    expect(deps.reportDeclined).toHaveBeenCalledWith(CALL_ID);
  });

  it('ignores events for another call', async () => {
    const { deps, listeners } = harness();

    const pending = runBackgroundDirectRing(OFFER, deps);
    await flush();
    listeners.get('answered')?.({ callControlId: 'v3:other' });

    await expect(pending).resolves.toBe('expired');
    expect(deps.reportAnswered).not.toHaveBeenCalled();
  });

  it('gives up on its own clock when nobody answers (RF-8)', async () => {
    jest.useFakeTimers();
    const { deps } = harness();

    const pending = runBackgroundDirectRing(OFFER, deps);
    await jest.advanceTimersByTimeAsync(1_001);

    await expect(pending).resolves.toBe('expired');
    expect(deps.endRegistration).toHaveBeenCalledTimes(1);
  });

  it('does not keep a registration that never came up', async () => {
    const { deps } = harness();
    (deps.beginRegistration as jest.Mock).mockRejectedValue(new Error('no session'));

    await expect(runBackgroundDirectRing(OFFER, deps)).resolves.toBe('expired');
    expect(deps.reportAnswered).not.toHaveBeenCalled();
  });

  it('survives a failed verdict report: the ring still ends', async () => {
    const { deps, listeners } = harness();
    (deps.reportDeclined as jest.Mock).mockRejectedValue(new Error('offline'));

    const pending = runBackgroundDirectRing(OFFER, deps);
    await flush();
    listeners.get('declined')?.({ callControlId: CALL_ID });

    await expect(pending).resolves.toBe('declined');
    expect(deps.endRegistration).toHaveBeenCalledTimes(1);
  });
});
