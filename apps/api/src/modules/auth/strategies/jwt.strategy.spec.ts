import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuthenticatedUser, JwtStrategy } from './jwt.strategy';

const TEST_SECRET = 'unit-test-secret';

function configWith(secret: string | undefined): ConfigService {
  return {
    get: (key: string) => (key === 'JWT_SECRET' ? secret : undefined),
  } as unknown as ConfigService;
}

describe('JwtStrategy', () => {
  it('maps a valid access-token payload to the request user (RF-3)', () => {
    const strategy = new JwtStrategy(configWith(TEST_SECRET));

    const user = strategy.validate({
      sub: 7,
      email: 'user@example.com',
      tokenType: 'access',
    });

    expect(user).toEqual<AuthenticatedUser>({ user_id: 7, email: 'user@example.com' });
  });

  it('rejects a refresh token presented as an access token (RF-3)', () => {
    const strategy = new JwtStrategy(configWith(TEST_SECRET));

    expect(() =>
      strategy.validate({ sub: 7, email: 'user@example.com', tokenType: 'refresh' }),
    ).toThrow(UnauthorizedException);
  });

  it('rejects a payload without an access token type', () => {
    const strategy = new JwtStrategy(configWith(TEST_SECRET));

    expect(() => strategy.validate({ sub: 7 })).toThrow(UnauthorizedException);
  });

  it('refuses to construct when JWT_SECRET is missing so it never trusts a blank key', () => {
    expect(() => new JwtStrategy(configWith(undefined))).toThrow('JWT_SECRET is not configured');
  });
});
