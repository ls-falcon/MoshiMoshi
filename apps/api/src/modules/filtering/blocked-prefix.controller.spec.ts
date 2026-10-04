import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Request, Response } from 'express';
import * as request from 'supertest';

import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { BlockedPrefixController } from './blocked-prefix.controller';
import { BlockedPrefixService } from './services/blocked-prefix.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';

const PREFIXES_ENDPOINT = '/prefixes';
const USER = { user_id: 7, email: 'user@example.com' };

const VIEW = {
  prefixId: 1,
  countryCode: 'PE',
  prefix: '14',
  blockedNumber: '+5114',
  isDefault: false,
  createdAt: '2026-10-02T12:00:00.000Z',
};

describe('BlockedPrefixController (Spec 007 RF-1, RF-14, RF-20)', () => {
  let app: INestApplication;
  let service: {
    listPrefixes: jest.Mock;
    addPrefix: jest.Mock;
    deletePrefix: jest.Mock;
  };

  beforeEach(async () => {
    service = {
      listPrefixes: jest.fn().mockResolvedValue([VIEW]),
      addPrefix: jest.fn().mockResolvedValue({ prefix: VIEW, subsumedIds: [] }),
      deletePrefix: jest.fn().mockResolvedValue(true),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [BlockedPrefixController],
      providers: [{ provide: BlockedPrefixService, useValue: service }],
    })
      // The real guard runs the Passport 'jwt' strategy, which only exists once
      // AuthModule is registered. It is exercised by the auth suites; here it is
      // replaced so the controller's own behaviour is what is under test.
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));

    // Attach the verified subject the real JwtStrategy would provide.
    app.use((req: Request, _res: Response, next: () => void) => {
      (req as Request & { user?: AuthenticatedUser }).user = USER;
      next();
    });

    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  function server() {
    return request(app.getHttpServer());
  }

  /**
   * The global ValidationPipe reports `message` as a string array while service
   * rejections use a single string, so both shapes are flattened for assertions.
   */
  function messageOf(response: { body: { message?: unknown } }): string {
    const message = response.body.message;
    return Array.isArray(message) ? message.join(' ') : String(message ?? '');
  }

  describe('GET /prefixes (RF-15)', () => {
    it('returns the caller own prefixes in the shared envelope', async () => {
      const response = await server().get(PREFIXES_ENDPOINT);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        statusCode: 200,
        data: [VIEW],
        message: 'Prefijos bloqueados obtenidos correctamente.',
      });
    });

    it('scopes the query to the token subject', async () => {
      await server().get(PREFIXES_ENDPOINT);

      expect(service.listPrefixes).toHaveBeenCalledWith(USER.user_id);
    });

    it('returns an empty list when the user has no rules', async () => {
      service.listPrefixes.mockResolvedValue([]);

      const response = await server().get(PREFIXES_ENDPOINT);

      expect(response.body.data).toEqual([]);
    });
  });

  describe('POST /prefixes (RF-1, RF-3, RF-20)', () => {
    it('creates a prefix for the caller', async () => {
      const response = await server()
        .post(PREFIXES_ENDPOINT)
        .send({ countryCode: 'PE', prefix: '14' });

      expect(response.status).toBe(201);
      expect(service.addPrefix).toHaveBeenCalledWith(USER.user_id, 'PE', '14');
      expect(response.body.data).toEqual({ prefix: VIEW, subsumedIds: [] });
    });

    it('reports a rejected prefix in Spanish (RF-20)', async () => {
      service.addPrefix.mockRejectedValue(
        new (await import('@nestjs/common')).BadRequestException(
          'No puedes bloquear el país completo.',
        ),
      );

      const response = await server()
        .post(PREFIXES_ENDPOINT)
        .send({ countryCode: 'PE', prefix: '51' });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe('No puedes bloquear el país completo.');
    });

    it('rejects a missing country code before the service is called', async () => {
      const response = await server().post(PREFIXES_ENDPOINT).send({ prefix: '14' });

      expect(response.status).toBe(400);
      expect(messageOf(response)).toContain('código de país');
      expect(service.addPrefix).not.toHaveBeenCalled();
    });

    it('rejects an empty prefix with a Spanish message', async () => {
      const response = await server()
        .post(PREFIXES_ENDPOINT)
        .send({ countryCode: 'PE', prefix: '' });

      expect(response.status).toBe(400);
      expect(messageOf(response)).toContain('dígito');
    });

    it('leaves digit validation to the shared validator, not the DTO (RF-4)', async () => {
      // The DTO deliberately does not enforce digits: the shared
      // `validatePrefixInput` strips separators such as "1-4" before checking,
      // so a rule enforced here would reject input the mobile form accepts and
      // the two platforms would disagree (Constitution §7).
      const response = await server()
        .post(PREFIXES_ENDPOINT)
        .send({ countryCode: 'PE', prefix: '1a4' });

      expect(response.status).toBe(201);
      expect(service.addPrefix).toHaveBeenCalledWith(USER.user_id, 'PE', '1a4');
    });
  });

  describe('DELETE /prefixes/:id (RF-14, RF-17)', () => {
    it('deletes a prefix owned by the caller', async () => {
      const response = await server().delete(`${PREFIXES_ENDPOINT}/1`);

      expect(response.status).toBe(200);
      expect(service.deletePrefix).toHaveBeenCalledWith(USER.user_id, 1);
      expect(response.body.message).toBe('Prefijo bloqueado eliminado correctamente.');
    });

    it('returns 404 when the prefix is not the caller own (RF-14)', async () => {
      service.deletePrefix.mockResolvedValue(false);

      const response = await server().delete(`${PREFIXES_ENDPOINT}/99`);

      expect(response.status).toBe(404);
      expect(response.body.message).toBe('Prefijo bloqueado no encontrado.');
    });

    it('rejects a non-numeric id before the service is called', async () => {
      const response = await server().delete(`${PREFIXES_ENDPOINT}/abc`);

      expect(response.status).toBe(400);
      expect(service.deletePrefix).not.toHaveBeenCalled();
    });
  });
});