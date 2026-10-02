import { Controller, Get, INestApplication, Req, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';

import { AuthenticatedUser, JwtStrategy } from '../strategies/jwt.strategy';
import { JWT_AUTH_GUARD_MESSAGE, JwtAuthGuard } from './jwt-auth.guard';

const TEST_SECRET = 'unit-test-secret';

function configWith(secret: string): ConfigService {
  return {
    get: (key: string) => (key === 'JWT_SECRET' ? secret : undefined),
  } as unknown as ConfigService;
}

@Controller('protected')
class ProtectedProbeController {
  @Get()
  @UseGuards(JwtAuthGuard)
  read(@Req() req: { user: AuthenticatedUser }): AuthenticatedUser {
    return req.user;
  }
}

describe('JwtAuthGuard', () => {
  let app: INestApplication;
  let jwtService: JwtService;

  const accessPayload = { sub: 7, email: 'user@example.com', tokenType: 'access' };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        PassportModule,
        JwtModule.register({ secret: TEST_SECRET, signOptions: { expiresIn: '900s' } }),
      ],
      controllers: [ProtectedProbeController],
      providers: [
        JwtStrategy,
        { provide: ConfigService, useValue: configWith(TEST_SECRET) },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    jwtService = moduleRef.get(JwtService);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('authorizes a valid access token without any database provider (RF-3, RF-19)', async () => {
    const token = jwtService.sign(accessPayload);

    const response = await request(app.getHttpServer())
      .get('/protected')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(response.body).toEqual({ user_id: 7, email: 'user@example.com' });
  });

  it('rejects a request with no token with a generic Spanish 401 (RF-4)', async () => {
    const response = await request(app.getHttpServer()).get('/protected').expect(401);

    expect(response.body.message).toBe(JWT_AUTH_GUARD_MESSAGE);
  });

  it('rejects an expired access token (RF-4)', async () => {
    const token = jwtService.sign(accessPayload, { expiresIn: -60 });

    await request(app.getHttpServer())
      .get('/protected')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
  });

  it('accepts an access token inside the 30-second clock-skew leeway (RF-1 edge case)', async () => {
    const token = jwtService.sign(accessPayload, { expiresIn: -10 });

    await request(app.getHttpServer())
      .get('/protected')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
  });

  it('rejects a token whose signature was altered (RF-4)', async () => {
    const token = jwtService.sign(accessPayload);
    const lastChar = token.slice(-1);
    const altered = token.slice(0, -1) + (lastChar === 'a' ? 'b' : 'a');

    await request(app.getHttpServer())
      .get('/protected')
      .set('Authorization', `Bearer ${altered}`)
      .expect(401);
  });

  it('rejects a refresh token used as an access token (RF-3, RF-4)', async () => {
    const token = jwtService.sign({ ...accessPayload, tokenType: 'refresh' });

    await request(app.getHttpServer())
      .get('/protected')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
  });

  it('never discloses token validation details in the rejection body (RF-4)', async () => {
    const token = jwtService.sign(accessPayload, { expiresIn: -60 });

    const response = await request(app.getHttpServer())
      .get('/protected')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);

    expect(JSON.stringify(response.body)).not.toMatch(/jwt|expired|malformed|signature/i);
  });
});
