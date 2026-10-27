import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Request, Response } from 'express';
import * as request from 'supertest';

import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';
import { PersonalListController } from './personal-list.controller';
import { PersonalListService } from './services/personal-list.service';

const USER = { user_id: 7, email: 'user@example.com' };
const HASH = 'a'.repeat(64);

describe('PersonalListController (Spec 015 RF-11, RF-12, RF-24)', () => {
  let app: INestApplication;
  let service: { keyForUser: jest.Mock; sync: jest.Mock };

  beforeEach(async () => {
    service = {
      keyForUser: jest.fn().mockReturnValue('b'.repeat(64)),
      sync: jest.fn().mockResolvedValue({
        applied: 1,
        entries: { ALLOW: 1, BLOCK: 0 },
      }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [PersonalListController],
      providers: [{ provide: PersonalListService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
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

  it('returns the per-user key in the shared envelope', async () => {
    const response = await server().get('/personal-lists/key').expect(200);

    expect(response.body).toEqual({
      statusCode: 200,
      data: { key: 'b'.repeat(64) },
      message: 'Clave de listas obtenida correctamente.',
    });
    expect(service.keyForUser).toHaveBeenCalledWith(USER.user_id);
  });

  it('syncs the delta scoped to the authenticated user', async () => {
    const changes = [{ listType: 'ALLOW', action: 'ADD', numberHash: HASH }];

    const response = await server().post('/personal-lists/sync').send({ changes }).expect(200);

    expect(service.sync).toHaveBeenCalledWith(USER.user_id, changes);
    expect(response.body.data).toEqual({
      applied: 1,
      entries: { ALLOW: 1, BLOCK: 0 },
    });
  });

  it('rejects a request that carries a plaintext number', async () => {
    await server()
      .post('/personal-lists/sync')
      .send({
        changes: [
          {
            listType: 'ALLOW',
            action: 'ADD',
            numberHash: HASH,
            phoneNumber: '+51999999999',
          },
        ],
      })
      .expect(400);

    expect(service.sync).not.toHaveBeenCalled();
  });

  it('rejects a hash that is not lowercase hex SHA-256', async () => {
    await server()
      .post('/personal-lists/sync')
      .send({
        changes: [{ listType: 'ALLOW', action: 'ADD', numberHash: 'A'.repeat(64) }],
      })
      .expect(400);

    expect(service.sync).not.toHaveBeenCalled();
  });

  it('rejects an unknown list or action', async () => {
    await server()
      .post('/personal-lists/sync')
      .send({ changes: [{ listType: 'MAYBE', action: 'ADD', numberHash: HASH }] })
      .expect(400);

    await server()
      .post('/personal-lists/sync')
      .send({ changes: [{ listType: 'ALLOW', action: 'UPSERT', numberHash: HASH }] })
      .expect(400);
  });
});
