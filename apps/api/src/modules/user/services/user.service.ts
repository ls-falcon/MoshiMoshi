import { Injectable, NotFoundException } from '@nestjs/common';
import type { UserProfile } from '@moshimoshi/shared';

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
   * Reads the account's public profile.
   *
   * The Telnyx virtual number is the backend's to know (AGENTS.md 2.1), so the
   * app asks here instead of persisting a value that a reassignment would make
   * stale. Only the three fields a client may see are selected; the FCM token is
   * deliberately never read back (RF-16).
   */
  async getProfile(userId: number): Promise<UserProfile> {
    const user = await this.prisma.user.findUnique({
      where: { user_id: userId },
      select: {
        user_id: true,
        email: true,
        first_name: true,
        last_name: true,
        telnyx_number: true,
      },
    });

    if (user === null) {
      throw new NotFoundException('La cuenta no existe.');
    }

    return {
      userId: user.user_id,
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
      telnyxNumber: user.telnyx_number,
    };
  }

  /**
   * Updates the account's editable names (Spec 011 RF-5).
   *
   * Only the names are writable, and they arrive already trimmed by the DTO's
   * `@Transform`, so this never sees surrounding whitespace. The row is re-read
   * and returned so the client gets the stored truth rather than echoing what it
   * sent, and a removed account fails with the same not-found the read path uses.
   */
  async updateProfile(userId: number, firstName: string, lastName: string): Promise<UserProfile> {
    const existing = await this.prisma.user.findUnique({
      where: { user_id: userId },
      select: { user_id: true },
    });

    if (existing === null) {
      throw new NotFoundException('La cuenta no existe.');
    }

    await this.prisma.user.update({
      where: { user_id: userId },
      data: { first_name: firstName, last_name: lastName },
    });

    return this.getProfile(userId);
  }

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
