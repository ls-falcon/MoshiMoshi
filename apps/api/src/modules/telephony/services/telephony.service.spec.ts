import { ForbiddenException } from '@nestjs/common';

import { TooManyRequestsException } from '../../../common/exceptions/too-many-requests.exception';
import type { PrismaService } from '../../../prisma/prisma.service';
import { TelephonyService } from './telephony.service';
import type { EphemeralTelnyxToken, TelnyxWebRtcService } from './telnyx-webrtc.service';
import { TOKEN_REQUEST_LIMIT, TelephonyRateLimiterService } from './telephony-rate-limiter.service';

/**
 * Spec 003 unit suite for the issuance orchestration (RF-1, RF-4, RF-5, RF-8,
 * RF-10).
 *
 * Both external boundaries — the database and Telnyx — are mocked, so the
 * assertions focus on the orchestration itself: who is allowed to receive a
 * token, when the rate limit is consumed relative to the upstream call, what is
 * persisted, and what is never returned.
 */

const VIRTUAL_NUMBER = '+18005550100';
const CREDENTIAL_ID = 'cred-uuid-9876';
const SIP_USERNAME = 'gencred-test-42';
const COMMUNICATION_TOKEN = 'eyJhbGciOiJIUzUxMiJ9.payload.signature';

describe('TelephonyService', () => {
  let service: TelephonyService;
  let prisma: {
    user: { findFirst: jest.Mock };
    telephonyTokenLog: { create: jest.Mock };
  };
  let telnyx: { issueEphemeralToken: jest.Mock };
  let rateLimiter: { consume: jest.Mock };
  let issued: EphemeralTelnyxToken;

  beforeEach(() => {
    issued = {
      token: COMMUNICATION_TOKEN,
      credentialId: CREDENTIAL_ID,
      expiresAt: new Date('2026-01-01T01:00:00.000Z'),
      sipUsername: SIP_USERNAME,
    };

    prisma = {
      user: { findFirst: jest.fn() },
      telephonyTokenLog: { create: jest.fn().mockResolvedValue({ token_log_id: 1 }) },
    };
    telnyx = { issueEphemeralToken: jest.fn().mockResolvedValue(issued) };
    rateLimiter = { consume: jest.fn() };

    service = new TelephonyService(
      prisma as unknown as PrismaService,
      telnyx as unknown as TelnyxWebRtcService,
      rateLimiter as unknown as TelephonyRateLimiterService,
    );
  });

  function verifiedActiveUser(overrides: Record<string, unknown> = {}) {
    return {
      user_id: 7,
      email: 'user@example.com',
      telnyx_number: VIRTUAL_NUMBER,
      is_active: true,
      is_verified: true,
      ...overrides,
    };
  }

  it('issues a scoped token for an active, verified user and returns the wire contract (RF-1)', async () => {
    prisma.user.findFirst.mockResolvedValue(verifiedActiveUser());

    const response = await service.issueEphemeralToken(7);

    expect(response.statusCode).toBe(201);
    expect(response.data).toEqual({
      token: COMMUNICATION_TOKEN,
      expiresAt: '2026-01-01T01:00:00.000Z',
      virtualNumber: VIRTUAL_NUMBER,
      sipUsername: SIP_USERNAME,
    });
    expect(response.message).toMatch(/token de telefonía/i);

    // The upstream scope is the user's own assigned virtual number, never values
    // supplied by the caller (RF-1, RF-4).
    expect(telnyx.issueEphemeralToken).toHaveBeenCalledWith(VIRTUAL_NUMBER);
  });

  it('does not leak the internal credential id onto the wire (RF-2, RF-10)', async () => {
    prisma.user.findFirst.mockResolvedValue(verifiedActiveUser());

    const response = await service.issueEphemeralToken(7);

    expect(Object.keys(response.data).sort()).toEqual([
      'expiresAt',
      'sipUsername',
      'token',
      'virtualNumber',
    ]);
    expect(response.data.sipUsername).toBe(SIP_USERNAME);
    expect(JSON.stringify(response.data)).not.toContain(CREDENTIAL_ID);
  });

  it('records the issuance without persisting the raw token (RF-8, RF-10)', async () => {
    prisma.user.findFirst.mockResolvedValue(verifiedActiveUser());

    await service.issueEphemeralToken(7);

    expect(prisma.telephonyTokenLog.create).toHaveBeenCalledTimes(1);
    const stored = prisma.telephonyTokenLog.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(stored).toMatchObject({
      user_id: 7,
      token_identifier: CREDENTIAL_ID,
      expires_at: issued.expiresAt,
    });
    expect(JSON.stringify(stored)).not.toContain(COMMUNICATION_TOKEN);
  });

  it('rejects an unknown user without calling Telnyx (RF-4, RF-5)', async () => {
    prisma.user.findFirst.mockResolvedValue(null);

    await expect(service.issueEphemeralToken(7)).rejects.toBeInstanceOf(ForbiddenException);
    expect(telnyx.issueEphemeralToken).not.toHaveBeenCalled();
    expect(prisma.telephonyTokenLog.create).not.toHaveBeenCalled();
  });

  it('rejects an unverified account (RF-5)', async () => {
    prisma.user.findFirst.mockResolvedValue(verifiedActiveUser({ is_verified: false }));

    await expect(service.issueEphemeralToken(7)).rejects.toBeInstanceOf(ForbiddenException);
    expect(telnyx.issueEphemeralToken).not.toHaveBeenCalled();
  });

  it('rejects a deactivated account (RF-5)', async () => {
    prisma.user.findFirst.mockResolvedValue(verifiedActiveUser({ is_active: false }));

    await expect(service.issueEphemeralToken(7)).rejects.toBeInstanceOf(ForbiddenException);
    expect(telnyx.issueEphemeralToken).not.toHaveBeenCalled();
  });

  it('rejects a verified account that has no virtual number to scope to (RF-1)', async () => {
    prisma.user.findFirst.mockResolvedValue(verifiedActiveUser({ telnyx_number: null }));

    await expect(service.issueEphemeralToken(7)).rejects.toBeInstanceOf(ForbiddenException);
    expect(telnyx.issueEphemeralToken).not.toHaveBeenCalled();
  });

  it('enforces the rate limit before spending an upstream call (RF-6)', async () => {
    prisma.user.findFirst.mockResolvedValue(verifiedActiveUser());
    rateLimiter.consume.mockImplementation(() => {
      throw new TooManyRequestsException();
    });

    await expect(service.issueEphemeralToken(7)).rejects.toBeInstanceOf(TooManyRequestsException);
    expect(rateLimiter.consume).toHaveBeenCalledWith(7);
    expect(telnyx.issueEphemeralToken).not.toHaveBeenCalled();
    expect(prisma.telephonyTokenLog.create).not.toHaveBeenCalled();
  });

  it('consumes one rate-limit slot per issuance (RF-6)', async () => {
    prisma.user.findFirst.mockResolvedValue(verifiedActiveUser());
    const realLimiter = new TelephonyRateLimiterService();
    service = new TelephonyService(
      prisma as unknown as PrismaService,
      telnyx as unknown as TelnyxWebRtcService,
      realLimiter,
    );

    for (let request = 1; request <= TOKEN_REQUEST_LIMIT; request += 1) {
      await service.issueEphemeralToken(7);
    }

    await expect(service.issueEphemeralToken(7)).rejects.toBeInstanceOf(TooManyRequestsException);
  });
});
