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
}
