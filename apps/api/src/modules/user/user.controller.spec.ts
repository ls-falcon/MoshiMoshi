import { Test, TestingModule } from '@nestjs/testing';

import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { UserController } from './user.controller';
import { UserService } from './services/user.service';

describe('UserController', () => {
  let controller: UserController;
  let service: {
    getProfile: jest.Mock;
    updateProfile: jest.Mock;
    registerDeviceToken: jest.Mock;
    clearDeviceToken: jest.Mock;
  };

  const request = { user: { user_id: 7, email: 'maria@example.com' } as AuthenticatedUser };

  const PROFILE = {
    userId: 7,
    email: 'maria@example.com',
    firstName: 'María',
    lastName: 'Quispe',
    telnyxNumber: '+18005550100',
  };

  beforeEach(async () => {
    service = {
      getProfile: jest.fn().mockResolvedValue(PROFILE),
      updateProfile: jest.fn().mockResolvedValue(PROFILE),
      registerDeviceToken: jest.fn().mockResolvedValue(undefined),
      clearDeviceToken: jest.fn().mockResolvedValue(undefined),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [UserController],
      providers: [{ provide: UserService, useValue: service }],
    }).compile();

    controller = moduleRef.get(UserController);
  });

  describe('getProfile (GET /users/me)', () => {
    it('returns the profile wrapped in the standard envelope', async () => {
      await expect(controller.getProfile(request)).resolves.toEqual({
        statusCode: 200,
        data: PROFILE,
        message: 'Perfil del usuario.',
      });
    });

    it('reads the profile for the authenticated subject, never a body id', async () => {
      await controller.getProfile(request);

      expect(service.getProfile).toHaveBeenCalledWith(7);
    });
  });

  describe('updateProfile (PATCH /users/me, Spec 011 RF-5)', () => {
    it('updates the authenticated account and returns the envelope', async () => {
      await expect(
        controller.updateProfile({ firstName: 'María', lastName: 'Quispe' }, request),
      ).resolves.toEqual({
        statusCode: 200,
        data: PROFILE,
        message: 'Perfil actualizado.',
      });
    });

    it('keys the update to the authenticated subject, never a body id', async () => {
      await controller.updateProfile({ firstName: 'María', lastName: 'Quispe' }, request);

      expect(service.updateProfile).toHaveBeenCalledWith(7, 'María', 'Quispe');
    });
  });
});
