import { Body, Controller, INestApplication, Post, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import * as request from 'supertest';
import { VALIDATION_PIPE_OPTIONS } from '../../../common/validation-pipe.options';
import { RegisterUserDto } from './register-user.dto';

describe('RegisterUserDto', () => {
  const originalDefaultCountry = process.env.DEFAULT_COUNTRY_CODE;

  afterEach(() => {
    if (originalDefaultCountry === undefined) {
      delete process.env.DEFAULT_COUNTRY_CODE;
    } else {
      process.env.DEFAULT_COUNTRY_CODE = originalDefaultCountry;
    }
  });

  it('passes validation with valid email, password, and phone number', async () => {
    const dto = plainToInstance(RegisterUserDto, {
      email: 'user@example.com',
      password: 'SecurePassword123',
      telephoneNumber: '+51999999999',
    });

    const errors = await validate(dto);
    expect(errors.length).toBe(0);
  });

  it('normalizes telephone number with formatting spaces/dashes into E.164', async () => {
    const dto = plainToInstance(RegisterUserDto, {
      email: 'user@example.com',
      password: 'SecurePassword123',
      telephoneNumber: '+51 999 999 999',
    });

    const errors = await validate(dto);
    expect(errors.length).toBe(0);
    expect(dto.telephoneNumber).toBe('+51999999999');
  });

  it('fails validation when email is invalid with a Spanish error message', async () => {
    const dto = plainToInstance(RegisterUserDto, {
      email: 'not-an-email',
      password: 'SecurePassword123',
      telephoneNumber: '+51999999999',
    });

    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
    const emailError = errors.find((err) => err.property === 'email');
    expect(emailError).toBeDefined();
    expect(Object.values(emailError!.constraints!)).toContain('El correo electrónico debe tener un formato válido');
  });

  it('fails validation when password is fewer than 8 characters with a Spanish error message', async () => {
    const dto = plainToInstance(RegisterUserDto, {
      email: 'user@example.com',
      password: 'short',
      telephoneNumber: '+51999999999',
    });

    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
    const passwordError = errors.find((err) => err.property === 'password');
    expect(passwordError).toBeDefined();
    expect(Object.values(passwordError!.constraints!)).toContain('La contraseña debe tener al menos 8 caracteres');
  });

  it('fails validation when telephone number is invalid with a Spanish error message', async () => {
    const dto = plainToInstance(RegisterUserDto, {
      email: 'user@example.com',
      password: 'SecurePassword123',
      telephoneNumber: 'invalid-phone',
    });

    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
    const phoneError = errors.find((err) => err.property === 'telephoneNumber');
    expect(phoneError).toBeDefined();
    expect(Object.values(phoneError!.constraints!)).toContain('El número telefónico es inválido');
  });

  describe('national-format normalisation (RF-3 edge case, spec.md:54)', () => {
    it('resolves a national number using the country sent with the request', async () => {
      const dto = plainToInstance(RegisterUserDto, {
        email: 'user@example.com',
        password: 'SecurePassword123',
        countryCode: 'PE',
        telephoneNumber: '999999999',
      });

      const errors = await validate(dto);
      expect(errors.length).toBe(0);
      expect(dto.telephoneNumber).toBe('+51999999999');
    });

    it('resolves a national number with a leading zero', async () => {
      const dto = plainToInstance(RegisterUserDto, {
        email: 'user@example.com',
        password: 'SecurePassword123',
        countryCode: 'PE',
        telephoneNumber: '0999999999',
      });

      const errors = await validate(dto);
      expect(errors.length).toBe(0);
      expect(dto.telephoneNumber).toBe('+51999999999');
    });

    it('accepts a lowercase country code', async () => {
      const dto = plainToInstance(RegisterUserDto, {
        email: 'user@example.com',
        password: 'SecurePassword123',
        countryCode: 'mx',
        telephoneNumber: '5512345678',
      });

      const errors = await validate(dto);
      expect(dto.countryCode).toBe('MX');
      expect(dto.telephoneNumber).toBe('+525512345678');
      expect(errors.length).toBe(0);
    });

    it('falls back to the DEFAULT_COUNTRY_CODE environment variable', async () => {
      process.env.DEFAULT_COUNTRY_CODE = 'CO';

      const dto = plainToInstance(RegisterUserDto, {
        email: 'user@example.com',
        password: 'SecurePassword123',
        telephoneNumber: '3001234567',
      });

      const errors = await validate(dto);
      expect(dto.telephoneNumber).toBe('+573001234567');
      expect(errors.length).toBe(0);
    });

    it('falls back to Peru when no country is supplied anywhere', async () => {
      delete process.env.DEFAULT_COUNTRY_CODE;

      const dto = plainToInstance(RegisterUserDto, {
        email: 'user@example.com',
        password: 'SecurePassword123',
        telephoneNumber: '999999999',
      });

      const errors = await validate(dto);
      expect(dto.telephoneNumber).toBe('+51999999999');
      expect(errors.length).toBe(0);
    });

    it('ignores the country hint for an already international number', async () => {
      const dto = plainToInstance(RegisterUserDto, {
        email: 'user@example.com',
        password: 'SecurePassword123',
        countryCode: 'US',
        telephoneNumber: '+51999999999',
      });

      const errors = await validate(dto);
      expect(dto.telephoneNumber).toBe('+51999999999');
      expect(errors.length).toBe(0);
    });

    it('rejects a country code that has no supported calling code', async () => {
      const dto = plainToInstance(RegisterUserDto, {
        email: 'user@example.com',
        password: 'SecurePassword123',
        countryCode: 'JP',
        telephoneNumber: '09012345678',
      });

      const errors = await validate(dto);
      const countryError = errors.find((err) => err.property === 'countryCode');
      expect(countryError).toBeDefined();
      expect(Object.values(countryError!.constraints!)).toContain('El código de país no es compatible');
    });
  });

  describe('strict E.164 bounds', () => {
    it('rejects a single-digit number that isValidE164 alone would accept', async () => {
      const dto = plainToInstance(RegisterUserDto, {
        email: 'user@example.com',
        password: 'SecurePassword123',
        telephoneNumber: '+1',
      });

      const errors = await validate(dto);
      const phoneError = errors.find((err) => err.property === 'telephoneNumber');
      expect(phoneError).toBeDefined();
      expect(Object.values(phoneError!.constraints!)).toContain('El número telefónico es inválido');
    });

    it('rejects a number longer than 15 digits', async () => {
      const dto = plainToInstance(RegisterUserDto, {
        email: 'user@example.com',
        password: 'SecurePassword123',
        telephoneNumber: '+5199999999999999',
      });

      const errors = await validate(dto);
      const phoneError = errors.find((err) => err.property === 'telephoneNumber');
      expect(phoneError).toBeDefined();
      expect(Object.values(phoneError!.constraints!)).toContain('El número telefónico es inválido');
    });
  });
});

@Controller('auth')
class RegisterProbeController {
  @Post('register')
  register(@Body() dto: RegisterUserDto): { statusCode: number; data: unknown; message: string } {
    return { statusCode: 201, data: dto, message: 'ok' };
  }
}

describe('RegisterUserDto over HTTP (ValidationPipe)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [RegisterProbeController],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('returns 201 with the normalized payload on a valid registration', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        email: 'user@example.com',
        password: 'SecurePassword123',
        countryCode: 'PE',
        telephoneNumber: '999 999 999',
      })
      .expect(201);

    expect(response.body.data.telephoneNumber).toBe('+51999999999');
  });

  it('returns 400 with a Spanish message for a malformed email', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        email: 'not-an-email',
        password: 'SecurePassword123',
        telephoneNumber: '+51999999999',
      })
      .expect(400);

    expect(response.body.message).toContain('El correo electrónico debe tener un formato válido');
  });

  it('returns 400 with a Spanish message for a short password', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        email: 'user@example.com',
        password: 'short',
        telephoneNumber: '+51999999999',
      })
      .expect(400);

    expect(response.body.message).toContain('La contraseña debe tener al menos 8 caracteres');
  });

  it('returns 400 with a Spanish message for an unparseable phone number', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        email: 'user@example.com',
        password: 'SecurePassword123',
        telephoneNumber: 'invalid-phone',
      })
      .expect(400);

    expect(response.body.message).toContain('El número telefónico es inválido');
  });

  it('returns every field error at once rather than only the first', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email: 'not-an-email', password: 'short', telephoneNumber: 'invalid-phone' })
      .expect(400);

    expect(response.body.message).toEqual(
      expect.arrayContaining([
        'El correo electrónico debe tener un formato válido',
        'La contraseña debe tener al menos 8 caracteres',
        'El número telefónico es inválido',
      ]),
    );
  });

  it('returns 400 for a property that is not declared on the DTO', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        email: 'user@example.com',
        password: 'SecurePassword123',
        telephoneNumber: '+51999999999',
        isAdmin: true,
      })
      .expect(400);

    expect(JSON.stringify(response.body.message)).toContain('isAdmin');
  });
});
