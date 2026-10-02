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
import { SignInDto } from './sign-in.dto';

describe('SignInDto', () => {
  it('passes validation with a valid email and password (RF-1, US-1)', async () => {
    const dto = plainToInstance(SignInDto, {
      email: 'user@example.com',
      password: 'SecurePassword123',
    });

    const errors = await validate(dto);
    expect(errors.length).toBe(0);
  });

  it('fails with a Spanish message when the email is missing (RF-21)', async () => {
    const dto = plainToInstance(SignInDto, { password: 'SecurePassword123' });

    const errors = await validate(dto);
    const emailError = errors.find((err) => err.property === 'email');
    expect(emailError).toBeDefined();
    expect(Object.values(emailError!.constraints!)).toContain(
      'El correo electrónico es requerido',
    );
  });

  it('fails with a Spanish message when the email is malformed (RF-21)', async () => {
    const dto = plainToInstance(SignInDto, {
      email: 'not-an-email',
      password: 'SecurePassword123',
    });

    const errors = await validate(dto);
    const emailError = errors.find((err) => err.property === 'email');
    expect(emailError).toBeDefined();
    expect(Object.values(emailError!.constraints!)).toContain(
      'El correo electrónico debe tener un formato válido',
    );
  });

  it('fails with a Spanish message when the password is missing (RF-21)', async () => {
    const dto = plainToInstance(SignInDto, { email: 'user@example.com' });

    const errors = await validate(dto);
    const passwordError = errors.find((err) => err.property === 'password');
    expect(passwordError).toBeDefined();
    expect(Object.values(passwordError!.constraints!)).toContain('La contraseña es requerida');
  });

  it('fails with a Spanish message when the password is not a string (RF-21)', async () => {
    const dto = plainToInstance(SignInDto, { email: 'user@example.com', password: 12345678 });

    const errors = await validate(dto);
    const passwordError = errors.find((err) => err.property === 'password');
    expect(passwordError).toBeDefined();
    expect(Object.values(passwordError!.constraints!)).toContain(
      'La contraseña debe ser una cadena de texto',
    );
  });

  it('does not impose a minimum password length at sign-in (RF-8)', async () => {
    const dto = plainToInstance(SignInDto, { email: 'user@example.com', password: 'short' });

    const errors = await validate(dto);
    expect(errors.length).toBe(0);
  });

  it('does not echo the password back in the validation messages (RF-20)', async () => {
    const dto = plainToInstance(SignInDto, { email: 'not-an-email', password: 'super-secret' });

    const errors = await validate(dto);
    const messages = errors.flatMap((err) => Object.values(err.constraints ?? {}));
    expect(messages.join(' ')).not.toContain('super-secret');
  });
});

@Controller('auth')
class SignInProbeController {
  @Post('login')
  @HttpCode(200)
  login(@Body() dto: SignInDto): { statusCode: number; data: unknown; message: string } {
    return { statusCode: 200, data: dto, message: 'ok' };
  }
}

describe('SignInDto over HTTP (ValidationPipe)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [SignInProbeController],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('returns 200 and passes the payload through on valid input', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'user@example.com', password: 'SecurePassword123' })
      .expect(200);

    expect(response.body.data.email).toBe('user@example.com');
  });

  it('returns 400 with Spanish messages for a malformed payload (RF-21)', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'not-an-email', password: '' })
      .expect(400);

    expect(response.body.message).toEqual(
      expect.arrayContaining([
        'El correo electrónico debe tener un formato válido',
        'La contraseña es requerida',
      ]),
    );
  });

  it('returns 400 for a property that is not declared on the DTO', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'user@example.com', password: 'SecurePassword123', isAdmin: true })
      .expect(400);

    expect(JSON.stringify(response.body.message)).toContain('isAdmin');
  });
});
