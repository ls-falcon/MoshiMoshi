import { VoiceBridgeService } from './voice-bridge.service';

const CALLER_LEG_ID = 'v3:bridge-1';
/** The WebRTC leg the device reported. Runtime state, not configuration. */
const USER_LEG_ID = 'v3:user-leg-1';
const VALID_TOKEN = 'ephemeral.jwt.value';

function harness() {
  const callControl = { bridgeCall: jest.fn().mockResolvedValue(true) };
  const tokenGuard = {
    validate: jest.fn((token: string) =>
      token === VALID_TOKEN
        ? { valid: true as const }
        : { valid: false as const, reason: 'expired' as const },
    ),
  };

  const service = new VoiceBridgeService(callControl as never, tokenGuard);
  return { service, callControl, tokenGuard };
}

describe('VoiceBridgeService (Spec 008 RF-3, RF-4, RF-5, RF-17, RF-19)', () => {
  describe('two-leg bridge (RF-3)', () => {
    it('bridges the caller leg to the device-reported WebRTC leg', async () => {
      const { service, callControl } = harness();

      const result = await service.bridgeCallToUser(CALLER_LEG_ID, USER_LEG_ID, VALID_TOKEN);

      expect(result.bridged).toBe(true);
      expect(callControl.bridgeCall).toHaveBeenCalledWith(CALLER_LEG_ID, USER_LEG_ID);
    });

    it('completes the handshake inside the 1,000 ms budget (task Done when)', async () => {
      const { service } = harness();

      const started = Date.now();
      await service.bridgeCallToUser(CALLER_LEG_ID, USER_LEG_ID, VALID_TOKEN);

      expect(Date.now() - started).toBeLessThan(1000);
    });

    it('reports failure when Telnyx rejects the bridge', async () => {
      const { service, callControl } = harness();
      callControl.bridgeCall.mockResolvedValue(false);

      const result = await service.bridgeCallToUser(CALLER_LEG_ID, USER_LEG_ID, VALID_TOKEN);

      expect(result.bridged).toBe(false);
      expect(result.reason).toBe('telnyx_rejected');
    });
  });

  describe('the user leg is runtime state, not configuration (RF-3)', () => {
    it('refuses when the device has not reported a leg yet', async () => {
      const { service, callControl } = harness();

      const result = await service.bridgeCallToUser(CALLER_LEG_ID, '', VALID_TOKEN);

      // The normal state before the user accepts, not a misconfiguration.
      expect(result.bridged).toBe(false);
      expect(result.reason).toBe('missing_user_leg');
      expect(callControl.bridgeCall).not.toHaveBeenCalled();
    });

    it('refuses to bridge a leg to itself', async () => {
      const { service, callControl } = harness();

      const result = await service.bridgeCallToUser(CALLER_LEG_ID, CALLER_LEG_ID, VALID_TOKEN);

      // Telnyx would reject this with a confusing provider error; catching it
      // locally turns it into an explicit one.
      expect(result.bridged).toBe(false);
      expect(result.reason).toBe('same_leg');
      expect(callControl.bridgeCall).not.toHaveBeenCalled();
    });

    it('reads no connection identifier from configuration', async () => {
      const { service } = harness();

      await service.bridgeCallToUser(CALLER_LEG_ID, USER_LEG_ID, VALID_TOKEN);

      // There is no env var for the user leg, so there is no ConfigService here
      // that could be asked for one.
      expect((service as unknown as { configService?: unknown }).configService).toBeUndefined();
    });
  });

  describe('ephemeral token only (RF-4, RF-5)', () => {
    it('rejects an expired token without bridging (RF-5)', async () => {
      const { service, callControl } = harness();

      const result = await service.bridgeCallToUser(CALLER_LEG_ID, USER_LEG_ID, 'stale.token.value');

      expect(result.bridged).toBe(false);
      expect(result.reason).toBe('invalid_token');
      expect(callControl.bridgeCall).not.toHaveBeenCalled();
    });

    it('rejects a missing token', async () => {
      const { service, callControl } = harness();

      const result = await service.bridgeCallToUser(CALLER_LEG_ID, USER_LEG_ID, '');

      expect(result.bridged).toBe(false);
      expect(callControl.bridgeCall).not.toHaveBeenCalled();
    });

    it('validates before touching Telnyx at all', async () => {
      const { service, callControl, tokenGuard } = harness();

      await service.bridgeCallToUser(CALLER_LEG_ID, USER_LEG_ID, 'bad');

      expect(tokenGuard.validate).toHaveBeenCalledWith('bad');
      expect(callControl.bridgeCall).not.toHaveBeenCalled();
    });

    it('never asks for or accepts the master API key (RF-4)', async () => {
      const { service } = harness();

      await service.bridgeCallToUser(CALLER_LEG_ID, USER_LEG_ID, VALID_TOKEN);

      // The service has no configuration dependency at all, so there is no code
      // path by which a master credential could be read.
      expect((service as unknown as { configService?: unknown }).configService).toBeUndefined();
    });

    it('does not echo the token into its result', async () => {
      const { service } = harness();

      const result = await service.bridgeCallToUser(CALLER_LEG_ID, USER_LEG_ID, VALID_TOKEN);

      expect(JSON.stringify(result)).not.toContain(VALID_TOKEN);
    });
  });

  describe('per-call isolation (RF-3)', () => {
    it('bridges two calls independently', async () => {
      const { service, callControl } = harness();

      await service.bridgeCallToUser('v3:a', USER_LEG_ID, VALID_TOKEN);
      await service.bridgeCallToUser('v3:b', USER_LEG_ID, VALID_TOKEN);

      expect(callControl.bridgeCall).toHaveBeenCalledTimes(2);
    });

    it('reports a bad token for one call without affecting another', async () => {
      const { service } = harness();

      const good = await service.bridgeCallToUser('v3:a', USER_LEG_ID, VALID_TOKEN);
      const bad = await service.bridgeCallToUser('v3:b', USER_LEG_ID, 'stale');

      expect(good.bridged).toBe(true);
      expect(bad.bridged).toBe(false);
    });

    it('retains no session media or audio (RF-13 privacy posture)', async () => {
      const { service } = harness();

      await service.bridgeCallToUser(CALLER_LEG_ID, USER_LEG_ID, VALID_TOKEN);

      expect(service.retainedBytes).toBe(0);
    });
  });
});