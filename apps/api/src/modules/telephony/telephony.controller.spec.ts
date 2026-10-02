import 'reflect-metadata';

import { HttpStatus } from '@nestjs/common';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { TelephonyController } from './telephony.controller';
import { TelephonyService } from './services/telephony.service';

/**
 * Spec 003 unit suite for the HTTP boundary (RF-1, RF-4, RF-11, RF-14).
 *
 * The controller is intentionally thin: it must delegate with the authenticated
 * subject, never with a value from the request body, and it must be guarded.
 * Those two facts are what is asserted here; the end-to-end status mapping is
 * covered by the e2e suite.
 */
describe('TelephonyController', () => {
  it('delegates with the authenticated user id, never a client-supplied value (RF-1, RF-4)', async () => {
    const service = {
      issueEphemeralToken: jest.fn().mockResolvedValue({
        statusCode: 201,
        data: { token: 'jwt', expiresAt: '2026-01-01T01:00:00.000Z', virtualNumber: '+18005550100' },
        message: 'Token de telefonía emitido correctamente.',
      }),
    };
    const controller = new TelephonyController(service as unknown as TelephonyService);

    const response = await controller.createToken({
      user: { user_id: 7, email: 'user@example.com' },
    } as never);

    expect(service.issueEphemeralToken).toHaveBeenCalledWith(7);
    expect(response.statusCode).toBe(201);
    expect(response.data.token).toBe('jwt');
  });

  it('requires a JWT and answers 201 Created (RF-4, RF-11)', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      TelephonyController.prototype.createToken,
    ) as unknown[];

    expect(guards).toContain(JwtAuthGuard);

    const status = Reflect.getMetadata(
      '__httpCode__',
      TelephonyController.prototype.createToken,
    ) as number;

    expect(status).toBe(HttpStatus.CREATED);
  });
});
