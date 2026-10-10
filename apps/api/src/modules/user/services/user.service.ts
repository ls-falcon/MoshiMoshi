import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../prisma/prisma.service';

/**
 * Account lifecycle operations (Spec 002 RF-10).
 *
 * Deactivation is the authoritative way to cut off an account: flipping
 * `is_active` stops future sign-ins, and revoking every still-active refresh
 * token stops renewals before the 15-minute access token even expires. The two
 * writes are one transaction, because a deactivated account that still holds a
 * renewable session is deactivated in name only.
 */
@Injectable()
export class UserService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Deactivates an account and revokes all of its outstanding refresh tokens.
   *
   * Already-revoked rows are left untouched (`revoked_at: null`), so the
   * original revocation timestamps are preserved for audit.
   */
  async deactivateAccount(userId: number): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { user_id: userId },
        data: { is_active: false },
      });

      await tx.refreshToken.updateMany({
        where: { user_id: userId, revoked_at: null },
        data: { revoked_at: new Date() },
      });
    });
  }

  /**
   * Stores the device's FCM registration token (Spec 009 RF-13, RF-16).
   *
   * One token per user, so a re-registration overwrites the previous device: the
   * schema deliberately models a single device (AGENTS.md §5), and a second
   * device replacing the first is the correct reading of "at most one owner". The
   * backend never returns this value to a client.
   */
  async registerDeviceToken(userId: number, fcmToken: string): Promise<void> {
    await this.prisma.user.update({
      where: { user_id: userId },
      data: { fcm_token: fcmToken },
    });
  }

  /**
   * Forgets the device's token, so the account is undeliverable again.
   *
   * Called on sign-out: a token left behind would keep pushing calls to a device
   * the user has left, and RF-16 treats "no token" as unreachable.
   */
  async clearDeviceToken(userId: number): Promise<void> {
    await this.prisma.user.update({
      where: { user_id: userId },
      data: { fcm_token: null },
    });
  }
}
