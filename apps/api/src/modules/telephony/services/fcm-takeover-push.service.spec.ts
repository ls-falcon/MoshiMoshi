import type { PrismaService } from '../../../prisma/prisma.service';
import {
  FcmTakeoverPushService,
  UnregisteredFcmTokenError,
  buildFcmData,
} from './fcm-takeover-push.service';
import type { FcmMessagingClient } from './fcm-takeover-push.service';
import { BuildTakeoverPushPayload } from './takeover-notification.service';

const USER = 7;
const TOKEN = 'fcm-device-token-abc';
const PAYLOAD = BuildTakeoverPushPayload({
  callControlId: 'v3:takeover-1',
  callerNumber: '+51987654343',
  startedAtMs: 1_700_000_000_000,
});

function harness(options: { token?: string | null } = {}) {
  const prisma = {
    user: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ fcm_token: options.token === undefined ? TOKEN : options.token }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const messaging: FcmMessagingClient = { send: jest.fn().mockResolvedValue(undefined) };

  const service = new FcmTakeoverPushService(
    messaging,
    prisma as unknown as PrismaService,
  );
  return { service, prisma, messaging };
}

describe('FcmTakeoverPushService (Spec 008 RF-1, Spec 009 RF-16)', () => {
  it('reports undeliverable when the user has no registered token (RF-16)', async () => {
    const { service, messaging } = harness({ token: null });

    await expect(service.dispatchHighPriority(USER, PAYLOAD)).resolves.toBe(false);
    expect(messaging.send).not.toHaveBeenCalled();
  });

  it('sends to the registered token and reports delivery', async () => {
    const { service, messaging } = harness();

    await expect(service.dispatchHighPriority(USER, PAYLOAD)).resolves.toBe(true);
    expect(messaging.send).toHaveBeenCalledWith(TOKEN, PAYLOAD);
  });

  it('reports failure on a transient error without clearing the token', async () => {
    const { service, prisma, messaging } = harness();
    (messaging.send as jest.Mock).mockRejectedValue(new Error('network down'));

    await expect(service.dispatchHighPriority(USER, PAYLOAD)).resolves.toBe(false);
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it('clears a token FCM reports as unregistered (RF-13, RF-16)', async () => {
    const { service, prisma, messaging } = harness();
    (messaging.send as jest.Mock).mockRejectedValue(new UnregisteredFcmTokenError());

    await expect(service.dispatchHighPriority(USER, PAYLOAD)).resolves.toBe(false);
    // Scoped to the exact token, so a token refreshed in between is not cleared.
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { user_id: USER, fcm_token: TOKEN },
      data: { fcm_token: null },
    });
  });
});

describe('buildFcmData (FCM HTTP v1 wire format)', () => {
  it('stringifies every value, because FCM only accepts string data', () => {
    const data = buildFcmData(PAYLOAD);

    expect(Object.values(data).every((value) => typeof value === 'string')).toBe(true);
    expect(data).toMatchObject({
      type: 'active_call_takeover',
      callControlId: 'v3:takeover-1',
      callerNumber: '+51987654343',
      startedAtMs: '1700000000000',
    });
  });

  it('encodes the two actions as JSON so the device can parse them back', () => {
    const data = buildFcmData(PAYLOAD);

    expect(JSON.parse(data.actions)).toEqual({ answer: 'answer', decline: 'decline' });
    expect(data.deadlineAt).toBe(String(PAYLOAD.data.deadlineAt));
  });

  it('carries the screening context so the notification is self-sufficient (Spec 018, 016, 021)', () => {
    const withContext = BuildTakeoverPushPayload({
      callControlId: 'v3:takeover-2',
      callerNumber: '+51987654343',
      startedAtMs: 1_700_000_000_000,
      deadlineAtMs: 1_700_000_020_000,
      nameMatch: 'MATCH',
      callerIdentity: {
        carrier: 'Movistar Perú',
        lineType: 'MOBILE',
        riskScore: 12,
        riskLevel: 'LOW',
      },
    });

    const data = buildFcmData(withContext);

    expect(data.nameMatch).toBe('MATCH');
    expect(JSON.parse(data.callerIdentity ?? '{}')).toEqual({
      carrier: 'Movistar Perú',
      lineType: 'MOBILE',
      riskScore: 12,
      riskLevel: 'LOW',
    });
  });

  it('omits both fields when there is no screening context', () => {
    const data = buildFcmData(PAYLOAD);

    expect(data.nameMatch).toBeUndefined();
    expect(data.callerIdentity).toBeUndefined();
  });

  it('carries no credential material', () => {
    const serialized = JSON.stringify(buildFcmData(PAYLOAD)).toLowerCase();

    expect(serialized).not.toContain('apikey');
    expect(serialized).not.toContain('secret');
  });
});
