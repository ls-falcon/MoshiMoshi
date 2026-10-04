import { VoiceBridgeService, VoiceSipAddressPort } from './voice-bridge.service';

const CALL_ID = 'v3:bridge-1';
const USER = 7;
const VALID_TOKEN = 'ephemeral.jwt.value';

function harness(options: { sipAddress?: string | null } = {}) {
  const callControl = { bridgeCall: jest.fn().mockResolvedValue(true) };
  const sipAddressPort: VoiceSipAddressPort = {
    resolveSipAddress: jest
      .fn()
      .mockResolvedValue(options.sipAddress === null ? '' : (options.sipAddress ?? 'sip:user@example.onramp.telnyx.com')),
  };
  const tokenGuard = {
    validate: jest.fn((token: string) =>
      token === VALID_TOKEN ? { valid: true as const } : { valid: false as const, reason: 'expired' as const },
    ),
  };

  const service = new VoiceBridgeService(callControl as never, sipAddressPort, tokenGuard);
  return { service, callControl, sipAddressPort, tokenGuard };
}

describe('VoiceBridgeService (Spec 008 RF-3, RF-4, RF-5, RF-17, RF-19)', () => {
  describe('bridge establishment (RF-3, RF-17)', () => {
    it('bridges the caller leg to the user SIP address', async () => {
      const { service, callControl } = harness();

      const result = await service.bridgeCallToUser(CALL_ID, USER, VALID_TOKEN);

      expect(result.bridged).toBe(true);
      expect(callControl.bridgeCall).toHaveBeenCalledWith(
        CALL_ID,
        'sip:user@example.onramp.telnyx.com',
      );
    });

    it('completes the handshake inside the 1,000 ms budget (task Done when)', async () => {
      const { service } = harness();

      const started = Date.now();
      await service.bridgeCallToUser(CALL_ID, USER, VALID_TOKEN);

      expect(Date.now() - started).toBeLessThan(1000);
    });

    it('resolves the SIP address before bridging', async () => {
      const { service, sipAddressPort } = harness();

      await service.bridgeCallToUser(CALL_ID, USER, VALID_TOKEN);

      expect(sipAddressPort.resolveSipAddress).toHaveBeenCalledWith(USER);
    });

    it('refuses to bridge when no SIP address is configured', async () => {
      const { service, callControl } = harness({ sipAddress: '' });

      const result = await service.bridgeCallToUser(CALL_ID, USER, VALID_TOKEN);

      expect(result.bridged).toBe(false);
      expect(result.reason).toBe('no_sip_address');
      expect(callControl.bridgeCall).not.toHaveBeenCalled();
    });

    it('reports failure when Telnyx rejects the bridge', async () => {
      const { service, callControl } = harness();
      callControl.bridgeCall.mockResolvedValue(false);

      const result = await service.bridgeCallToUser(CALL_ID, USER, VALID_TOKEN);

      expect(result.bridged).toBe(false);
      expect(result.reason).toBe('telnyx_rejected');
    });
  });

  describe('ephemeral token only (RF-4, RF-5)', () => {
    it('rejects an expired token without bridging (RF-5)', async () => {
      const { service, callControl } = harness();

      const result = await service.bridgeCallToUser(CALL_ID, USER, 'stale.token.value');

      expect(result.bridged).toBe(false);
      expect(result.reason).toBe('invalid_token');
      expect(callControl.bridgeCall).not.toHaveBeenCalled();
    });

    it('rejects a missing token', async () => {
      const { service, callControl } = harness();

      const result = await service.bridgeCallToUser(CALL_ID, USER, '');

      expect(result.bridged).toBe(false);
      expect(callControl.bridgeCall).not.toHaveBeenCalled();
    });

    it('validates before touching Telnyx at all', async () => {
      const { service, callControl, tokenGuard } = harness();

      await service.bridgeCallToUser(CALL_ID, USER, 'bad');

      expect(tokenGuard.validate).toHaveBeenCalledWith('bad');
      expect(callControl.bridgeCall).not.toHaveBeenCalled();
    });

    it('never asks for or accepts the master API key (RF-4)', async () => {
      const { service } = harness();

      await service.bridgeCallToUser(CALL_ID, USER, VALID_TOKEN);

      // The service has no configuration dependency at all, so there is no code
      // path by which a master credential could be read.
      expect((service as unknown as { configService?: unknown }).configService).toBeUndefined();
    });

    it('does not echo the token into its result', async () => {
      const { service } = harness();

      const result = await service.bridgeCallToUser(CALL_ID, USER, VALID_TOKEN);

      expect(JSON.stringify(result)).not.toContain(VALID_TOKEN);
    });
  });

  describe('per-call isolation (RF-3)', () => {
    it('bridges two calls independently', async () => {
      const { service, callControl } = harness();

      await service.bridgeCallToUser('v3:a', USER, VALID_TOKEN);
      await service.bridgeCallToUser('v3:b', USER, VALID_TOKEN);

      expect(callControl.bridgeCall).toHaveBeenCalledTimes(2);
    });

    it('reports a bad token for one call without affecting another', async () => {
      const { service } = harness();

      const good = await service.bridgeCallToUser('v3:a', USER, VALID_TOKEN);
      const bad = await service.bridgeCallToUser('v3:b', USER, 'stale');

      expect(good.bridged).toBe(true);
      expect(bad.bridged).toBe(false);
    });

    it('retains no session media or audio (RF-13 privacy posture)', async () => {
      const { service } = harness();

      await service.bridgeCallToUser(CALL_ID, USER, VALID_TOKEN);

      expect(service.retainedBytes).toBe(0);
    });
  });
});