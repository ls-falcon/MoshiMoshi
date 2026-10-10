import { PrismaService } from '../../../prisma/prisma.service';
import { UserService } from './user.service';

describe('UserService', () => {
  let prisma: {
    user: { update: jest.Mock };
    refreshToken: { updateMany: jest.Mock };
    $transaction: jest.Mock;
  };
  let service: UserService;

  beforeEach(() => {
    prisma = {
      user: { update: jest.fn().mockResolvedValue({ user_id: 7, is_active: false }) },
      refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 3 }) },
      $transaction: jest.fn(async (arg: unknown) => {
        if (typeof arg === 'function') {
          return (arg as (tx: unknown) => Promise<unknown>)(prisma);
        }
        return Promise.all(arg as Array<Promise<unknown>>);
      }),
    };

    service = new UserService(prisma as unknown as PrismaService);
  });

  describe('deactivateAccount (Task 9: RF-10)', () => {
    it('sets the account inactive', async () => {
      await service.deactivateAccount(7);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { user_id: 7 },
        data: { is_active: false },
      });
    });

    it('revokes every active refresh token for the account', async () => {
      await service.deactivateAccount(7);

      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { user_id: 7, revoked_at: null },
        data: { revoked_at: expect.any(Date) },
      });
    });

    it('records the revocation timestamp', async () => {
      await service.deactivateAccount(7);

      const { data } = prisma.refreshToken.updateMany.mock.calls[0][0];
      expect(data.revoked_at).toBeInstanceOf(Date);
    });

    it('does both writes inside a single transaction (RF-10)', async () => {
      await service.deactivateAccount(7);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('only revokes sessions that are still active', async () => {
      await service.deactivateAccount(7);

      const { where } = prisma.refreshToken.updateMany.mock.calls[0][0];
      expect(where.revoked_at).toBeNull();
    });

    it('scopes the revocation to the deactivated account', async () => {
      await service.deactivateAccount(42);

      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { user_id: 42 } }),
      );

      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { user_id: 42, revoked_at: null } }),
      );
    });

    it('resolves without returning account data', async () => {
      await expect(service.deactivateAccount(7)).resolves.toBeUndefined();
    });
  });

  describe('registerDeviceToken (Task 13: RF-13, RF-16)', () => {
    it('stores the FCM token scoped to the authenticated user', async () => {
      await service.registerDeviceToken(7, 'device-token-abc');

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { user_id: 7 },
        data: { fcm_token: 'device-token-abc' },
      });
    });

    it('overwrites the previous token, because one user owns one device', async () => {
      await service.registerDeviceToken(7, 'second-device');

      expect(prisma.user.update).toHaveBeenCalledTimes(1);
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('clearDeviceToken (Task 13: RF-16)', () => {
    it('nulls the token so the account is undeliverable again', async () => {
      await service.clearDeviceToken(7);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { user_id: 7 },
        data: { fcm_token: null },
      });
    });
  });
});
