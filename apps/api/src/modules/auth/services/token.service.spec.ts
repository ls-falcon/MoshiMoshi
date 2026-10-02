import { InternalServerErrorException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'crypto';

import { PrismaService } from '../../../prisma/prisma.service';
import { REFRESH_TOKEN_HEX_LENGTH, TokenService } from './token.service';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

describe('TokenService', () => {
  let jwt: { sign: jest.Mock };
  let prisma: { refreshToken: { create: jest.Mock } };
  let config: ConfigService;
  let service: TokenService;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    jwt = { sign: jest.fn().mockReturnValue('signed.jwt') };

    prisma = {
      refreshToken: {
        create: jest.fn().mockResolvedValue({ token_id: 42 }),
      },
    };

    config = {
      get: jest.fn((key: string) => {
        if (key === 'JWT_SECRET') return 'test-secret-value';
        if (key === 'JWT_ACCESS_TTL') return '900s';
        if (key === 'JWT_REFRESH_TTL') return '604800s';
        return undefined;
      }),
    } as unknown as ConfigService;

    service = new TokenService(
      jwt as unknown as JwtService,
      config,
      prisma as unknown as PrismaService,
    );

    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('hashRefreshToken (RF-2)', () => {
    it('hashes the token with SHA-256 in hexadecimal', () => {
      const expected = createHash('sha256').update('opaque-token').digest('hex');

      expect(service.hashRefreshToken('opaque-token')).toBe(expected);
    });

    it('is deterministic for the same input', () => {
      expect(service.hashRefreshToken('same')).toBe(service.hashRefreshToken('same'));
    });

    it('never returns the token itself', () => {
      expect(service.hashRefreshToken('opaque-token')).not.toBe('opaque-token');
    });
  });

  describe('generateRefreshToken (RF-1, RF-2)', () => {
    it('generates a 256-bit token rendered as 64 hex characters', () => {
      const { token } = service.generateRefreshToken();

      expect(token).toHaveLength(REFRESH_TOKEN_HEX_LENGTH);
      expect(token).toMatch(/^[0-9a-f]{64}$/);
    });

    it('returns the SHA-256 hash of the generated token', () => {
      const { token, tokenHash } = service.generateRefreshToken();

      expect(tokenHash).toBe(service.hashRefreshToken(token));
    });

    it('expires exactly 7 days after generation (RF-1)', () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

      const { expiresAt } = service.generateRefreshToken();

      expect(expiresAt.getTime()).toBe(Date.now() + SEVEN_DAYS_MS);
      expect(expiresAt.toISOString()).toBe('2026-01-08T00:00:00.000Z');
    });

    it('produces a different token on every call', () => {
      expect(service.generateRefreshToken().token).not.toBe(
        service.generateRefreshToken().token,
      );
    });
  });

  describe('createRefreshToken (RF-2, RF-14)', () => {
    it('returns the raw token to the caller so it can be sent once (RF-2)', async () => {
      const { token } = await service.createRefreshToken(7, 'sign_in');

      expect(token).toMatch(/^[0-9a-f]{64}$/);
    });

    it('persists only the hash, never the raw token (RF-2)', async () => {
      const { token } = await service.createRefreshToken(7, 'sign_in');

      const args = prisma.refreshToken.create.mock.calls[0][0];
      expect(args.data.user_id).toBe(7);
      expect(args.data.token_hash).toBe(service.hashRefreshToken(token));
      expect(JSON.stringify(args)).not.toContain(token);
    });

    it('persists a 7-day expiry (RF-1)', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

      await service.createRefreshToken(7, 'sign_in');

      const args = prisma.refreshToken.create.mock.calls[0][0];
      expect(args.data.expires_at.toISOString()).toBe('2026-01-08T00:00:00.000Z');
    });

    it('honors a configured refresh lifetime', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const customConfig = {
        get: jest.fn((key: string) =>
          key === 'JWT_REFRESH_TTL' ? '3600s' : key === 'JWT_SECRET' ? 'secret' : undefined,
        ),
      } as unknown as ConfigService;
      const customService = new TokenService(
        jwt as unknown as JwtService,
        customConfig,
        prisma as unknown as PrismaService,
      );

      await customService.createRefreshToken(7, 'sign_in');

      const args = prisma.refreshToken.create.mock.calls[0][0];
      expect(args.data.expires_at.toISOString()).toBe('2026-01-01T01:00:00.000Z');
    });

    it('records the account id, timestamp, and issuance type (RF-14)', async () => {
      await service.createRefreshToken(7, 'refresh');

      expect(logSpy).toHaveBeenCalledTimes(1);
      const message = String(logSpy.mock.calls[0][0]);
      expect(message).toContain('7');
      expect(message).toContain('refresh');
      expect(message).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    });

    it('never writes the raw token to the log (RF-20)', async () => {
      const { token } = await service.createRefreshToken(7, 'sign_in');

      const logged = logSpy.mock.calls.map((call) => String(call[0])).join(' ');
      expect(logged).not.toContain(token);
    });
  });

  describe('issueAccessToken (RF-1)', () => {
    it('signs an access-type token for the subject', () => {
      service.issueAccessToken({ user_id: 7, email: 'user@example.com' });

      const [payload, options] = jwt.sign.mock.calls[0];
      expect(payload).toEqual({ sub: 7, email: 'user@example.com', tokenType: 'access' });
      expect(options).toEqual(
        expect.objectContaining({ secret: 'test-secret-value', expiresIn: '900s' }),
      );
    });

    it('refuses to sign when JWT_SECRET is missing', () => {
      const emptyConfig = {
        get: jest.fn().mockReturnValue(undefined),
      } as unknown as ConfigService;
      const unguarded = new TokenService(
        jwt as unknown as JwtService,
        emptyConfig,
        prisma as unknown as PrismaService,
      );

      expect(() =>
        unguarded.issueAccessToken({ user_id: 7, email: 'user@example.com' }),
      ).toThrow(InternalServerErrorException);
      expect(jwt.sign).not.toHaveBeenCalled();
    });
  });
});
