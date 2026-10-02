import {
  Body,
  Controller,
  HttpCode,
  INestApplication,
  Post,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import * as request from 'supertest';
import { VALIDATION_PIPE_OPTIONS } from '../../../common/validation-pipe.options';
import { RefreshTokenDto } from './refresh-token.dto';

describe('RefreshTokenDto', () => {
  it('passes validation with a token string (RF-5)', async () => {
    const dto = plainToInstance(RefreshTokenDto, { refreshToken: 'a'.repeat(64) });

    const errors = await validate(dto);
    expect(errors.length).toBe(0);
  });

  it('fails with a Spanish message when the token is missing (RF-21)', async () => {
    const dto = plainToInstance(RefreshTokenDto, {});

    const errors = await validate(dto);
    const tokenError = errors.find((err) => err.property === 'refreshToken');
    expect(tokenError).toBeDefined();
    expect(Object.values(tokenError!.constraints!)).toContain(
      'El token de actualización es requerido',
    );
  });

  it('fails with a Spanish message when the token is not a string (RF-21)', async () => {
    const dto = plainToInstance(RefreshTokenDto, { refreshToken: 12345 });

    const errors = await validate(dto);
    const tokenError = errors.find((err) => err.property === 'refreshToken');
    expect(tokenError).toBeDefined();
    expect(Object.values(tokenError!.constraints!)).toContain(
      'El token de actualización debe ser una cadena de texto',
    );
  });

  it('does not leak the token back in the validation messages (RF-20)', async () => {
    const dto = plainToInstance(RefreshTokenDto, { refreshToken: 12345 });

    const errors = await validate(dto);
    const messages = errors.flatMap((err) => Object.values(err.constraints ?? {}));
    expect(messages.join(' ')).not.toContain('12345');
  });
});

@Controller('auth')
class RefreshProbeController {
  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() dto: RefreshTokenDto): {
    statusCode: number;
    data: unknown;
    message: string;
  } {
    return { statusCode: 200, data: dto, message: 'ok' };
  }
}

describe('RefreshTokenDto over HTTP (ValidationPipe)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [RefreshProbeController],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('returns 200 on a valid token', async () => {
    await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: 'a'.repeat(64) })
      .expect(200);
  });

  it('returns 400 with a Spanish message when the token is absent', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({})
      .expect(400);

    expect(response.body.message).toContain('El token de actualización es requerido');
  });

  it('returns 400 for a property that is not declared on the DTO', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: 'a'.repeat(64), userId: 1 })
      .expect(400);

    expect(JSON.stringify(response.body.message)).toContain('userId');
  });
});
