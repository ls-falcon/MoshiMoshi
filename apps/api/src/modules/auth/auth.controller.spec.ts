import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, HttpStatus, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';

import { AuthController } from './auth.controller';
import { AuthService } from './services/auth.service';
import { RegistrationService } from './services/registration.service';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterUserDto } from './dto/register-user.dto';
import { SignInDto } from './dto/sign-in.dto';
import { VerifyCodeDto } from './dto/verify-code.dto';
import { TooManyRequestsException } from '../../common/exceptions/too-many-requests.exception';
import { VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';

describe('AuthController', () => {
  let controller: AuthController;
  let registration: {
    register: jest.Mock;
    resendVerificationCode: jest.Mock;
    verifyCode: jest.Mock;
  };
  let auth: {
    signIn: jest.Mock;
    refreshSession: jest.Mock;
    signOut: jest.Mock;
  };

  beforeEach(async () => {
    registration = {
      register: jest.fn().mockResolvedValue({ statusCode: 201, data: { email: 'u@e.com' }, message: 'ok' }),
      resendVerificationCode: jest.fn().mockResolvedValue({ statusCode: 201, data: {}, message: 'ok' }),
      verifyCode: jest.fn().mockResolvedValue({
        statusCode: 200,
        data: { accessToken: 'a', refreshToken: 'r', user: { telnyxNumber: '+18005550100' } },
        message: 'ok',
      }),
    };

    auth = {
      signIn: jest.fn().mockResolvedValue({
        statusCode: 200,
        data: { accessToken: 'access', refreshToken: 'refresh' },
        message: 'Inicio de sesión exitoso.',
      }),
      refreshSession: jest.fn().mockResolvedValue({
        statusCode: 200,
        data: { accessToken: 'new-access', refreshToken: 'new-refresh' },
        message: 'Sesión renovada correctamente.',
      }),
      signOut: jest.fn().mockResolvedValue({
        statusCode: 200,
        data: null,
        message: 'Sesión cerrada correctamente.',
      }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: RegistrationService, useValue: registration },
        { provide: AuthService, useValue: auth },
      ],
    }).compile();

    controller = moduleRef.get(AuthController);
  });

  /**
   * Exercises the same global pipe main.ts installs, so the DTO rules asserted in
   * Task 2 cannot drift from what these routes actually accept (RF-4).
   */
  function pipe() {
    return new ValidationPipe(VALIDATION_PIPE_OPTIONS);
  }

  /**
   * NestJS's default `exceptionFactory` puts the per-constraint messages in the
   * response body and leaves `error.message` as the generic "Bad Request
   * Exception", so the Spanish text a client actually receives has to be read
   * off the response rather than off the exception.
   */
  async function expectValidationError(run: () => Promise<unknown>, pattern: RegExp) {
    const error = await run().then(
      () => undefined,
      (thrown: unknown) => thrown as BadRequestException,
    );

    expect(error).toBeInstanceOf(BadRequestException);
    const body = error!.getResponse() as { message: string[] };
    expect(body.message.join(' ')).toMatch(pattern);
  }

  describe('POST /auth/register (RF-1, RF-4, RF-5)', () => {
    it('exposes the register route', () => {
      expect(typeof controller.register).toBe('function');
    });

    it('returns the standard envelope shape', async () => {
      const result = await controller.register({ email: 'u@e.com' } as never);

      expect(result).toEqual(
        expect.objectContaining({ statusCode: expect.any(Number), message: expect.any(String) }),
      );
    });

    it('rejects a malformed email with a Spanish message (RF-4, RF-26)', async () => {
      const dto = plainToInstance(RegisterUserDto, {
        email: 'not-an-email',
        password: '12345678',
        telephoneNumber: '+51999999999',
      });

      await expectValidationError(
        () => pipe().transform(dto, { type: 'body', metatype: RegisterUserDto }),
        /correo electrónico/i,
      );
    });

    it('rejects a password that does not meet the minimum length (RF-4)', async () => {
      const dto = plainToInstance(RegisterUserDto, {
        email: 'u@e.com',
        password: '123',
        telephoneNumber: '+51999999999',
      });

      await expectValidationError(
        () => pipe().transform(dto, { type: 'body', metatype: RegisterUserDto }),
        /contraseña/i,
      );
    });

    it('rejects an undeclared property instead of silently dropping it (RF-4)', async () => {
      const dto = plainToInstance(RegisterUserDto, {
        email: 'u@e.com',
        password: '12345678',
        telephoneNumber: '+51999999999',
        isAdmin: true,
      });

      await expectValidationError(
        () => pipe().transform(dto, { type: 'body', metatype: RegisterUserDto }),
        /isAdmin/i,
      );
    });

    it('forwards a valid payload to the service', async () => {
      await controller.register({ email: 'u@e.com', password: '12345678', telephoneNumber: '+51999999999' } as never);

      expect(registration.register).toHaveBeenCalledTimes(1);
    });
  });

  describe('POST /auth/verify-phone (RF-10, RF-11)', () => {
    it('exposes the verify route', () => {
      expect(typeof controller.verifyPhone).toBe('function');
    });

    it('returns the tokens and assigned number in the envelope', async () => {
      const result = await controller.verifyPhone({ email: 'u@e.com', code: '123456' } as never);

      expect(result.data).toEqual(
        expect.objectContaining({
          accessToken: 'a',
          refreshToken: 'r',
          user: { telnyxNumber: '+18005550100' },
        }),
      );
    });

    it('surfaces a service validation error unchanged (RF-12)', async () => {
      registration.verifyCode.mockRejectedValue(new BadRequestException('El código es inválido'));

      await expect(controller.verifyPhone({ email: 'u@e.com', code: '000000' } as never)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('rejects a code that is not exactly 6 digits (RF-4, RF-25)', async () => {
      const dto = plainToInstance(VerifyCodeDto, { email: 'u@e.com', code: '12345' });

      await expectValidationError(
        () => pipe().transform(dto, { type: 'body', metatype: VerifyCodeDto }),
        /6 dígitos/i,
      );
    });

    it('rejects a code containing letters before any outbound call is made', async () => {
      const dto = plainToInstance(VerifyCodeDto, { email: 'u@e.com', code: 'abcdef' });

      await expectValidationError(
        () => pipe().transform(dto, { type: 'body', metatype: VerifyCodeDto }),
        /6 dígitos/i,
      );
      expect(registration.verifyCode).not.toHaveBeenCalled();
    });
  });

  describe('POST /auth/resend-code (RF-14)', () => {
    it('exposes the resend route', () => {
      expect(typeof controller.resendCode).toBe('function');
    });

    it('lets the service rate-limit error propagate as 429', async () => {
      registration.resendVerificationCode.mockRejectedValue(new TooManyRequestsException('demasiados'));

      await expect(controller.resendCode({ email: 'u@e.com' } as never)).rejects.toThrow(
        TooManyRequestsException,
      );
    });

    it('responds with HTTP 429 so the client can distinguish it from a bad request', async () => {
      registration.resendVerificationCode.mockRejectedValue(new TooManyRequestsException('demasiados'));

      await expect(controller.resendCode({ email: 'u@e.com' } as never)).rejects.toMatchObject({
        status: HttpStatus.TOO_MANY_REQUESTS,
      });
    });
  });

  describe('POST /auth/login (Task 10: RF-1, RF-8)', () => {
    it('exposes the login route', () => {
      expect(typeof controller.login).toBe('function');
    });

    it('forwards the credentials to the auth service', async () => {
      await controller.login({ email: 'u@e.com', password: 'secret' } as never);

      expect(auth.signIn).toHaveBeenCalledWith({ email: 'u@e.com', password: 'secret' });
    });

    it('returns the signed session envelope from the service (RF-1)', async () => {
      const result = await controller.login({ email: 'u@e.com', password: 'secret' } as never);

      expect(result).toEqual(
        expect.objectContaining({
          statusCode: 200,
          data: { accessToken: 'access', refreshToken: 'refresh' },
        }),
      );
    });

    it('rejects a malformed email with a Spanish message before calling the service (RF-8)', async () => {
      const dto = plainToInstance(SignInDto, { email: 'not-an-email', password: 'secret' });

      await expectValidationError(
        () => pipe().transform(dto, { type: 'body', metatype: SignInDto }),
        /correo electrónico/i,
      );
    });

    it('rejects a missing password with a Spanish message', async () => {
      const dto = plainToInstance(SignInDto, { email: 'u@e.com' });

      await expectValidationError(
        () => pipe().transform(dto, { type: 'body', metatype: SignInDto }),
        /contraseña/i,
      );
    });

    it('propagates the generic 401 for invalid credentials (RF-8)', async () => {
      auth.signIn.mockRejectedValue(new UnauthorizedException('Las credenciales son incorrectas.'));

      await expect(
        controller.login({ email: 'u@e.com', password: 'wrong' } as never),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('propagates the 429 lockout so the client can show the countdown (RF-12, RF-16)', async () => {
      auth.signIn.mockRejectedValue(new TooManyRequestsException('bloqueada'));

      await expect(
        controller.login({ email: 'u@e.com', password: 'secret' } as never),
      ).rejects.toMatchObject({ status: HttpStatus.TOO_MANY_REQUESTS });
    });
  });

  describe('POST /auth/refresh (Task 10: RF-5)', () => {
    it('exposes the refresh route', () => {
      expect(typeof controller.refresh).toBe('function');
    });

    it('forwards the presented token to the auth service', async () => {
      await controller.refresh({ refreshToken: 'presented' } as never);

      expect(auth.refreshSession).toHaveBeenCalledWith({ refreshToken: 'presented' });
    });

    it('returns the rotated pair in the envelope (RF-5)', async () => {
      const result = await controller.refresh({ refreshToken: 'presented' } as never);

      expect(result.data).toEqual({ accessToken: 'new-access', refreshToken: 'new-refresh' });
    });

    it('rejects a missing refresh token with a Spanish message', async () => {
      const dto = plainToInstance(RefreshTokenDto, {});

      await expectValidationError(
        () => pipe().transform(dto, { type: 'body', metatype: RefreshTokenDto }),
        /token de actualización/i,
      );
    });

    it('propagates the 401 for a revoked or unknown token (RF-7)', async () => {
      auth.refreshSession.mockRejectedValue(new UnauthorizedException('inválido'));

      await expect(controller.refresh({ refreshToken: 'revoked' } as never)).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('POST /auth/logout (Task 10: RF-11)', () => {
    it('exposes the logout route', () => {
      expect(typeof controller.logout).toBe('function');
    });

    it('forwards the presented token to the auth service', async () => {
      await controller.logout({ refreshToken: 'presented' } as never);

      expect(auth.signOut).toHaveBeenCalledWith({ refreshToken: 'presented' });
    });

    it('returns the standard success envelope (RF-11)', async () => {
      const result = await controller.logout({ refreshToken: 'presented' } as never);

      expect(result).toEqual(
        expect.objectContaining({ statusCode: 200, message: expect.any(String) }),
      );
    });

    it('rejects a non-string refresh token before the service is called', async () => {
      const dto = plainToInstance(RefreshTokenDto, { refreshToken: 123 });

      await expectValidationError(
        () => pipe().transform(dto, { type: 'body', metatype: RefreshTokenDto }),
        /token de actualización/i,
      );
      expect(auth.signOut).not.toHaveBeenCalled();
    });
  });
});
