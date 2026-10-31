import { Injectable, Logger } from '@nestjs/common';
import { isAvailabilityProfile } from '@moshimoshi/shared';
import type { AvailabilityProfile } from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';

/**
 * Spec 022: the user's availability profile, cloud side.
 *
 * The profile answers one question at signalling time — how should an unknown
 * call be treated? — so the read has to stay inside the 300 ms normative budget
 * (RF-20): it is a single indexed lookup on the unique `user_id`, it never writes,
 * and it fails open to `AVAILABLE` so a lookup error cannot tighten filtering by
 * accident.
 */
@Injectable()
export class AvailabilityProfileService {
  private readonly logger = new Logger(AvailabilityProfileService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** RF-10, RF-18: the owner's profile, or AVAILABLE when the row does not exist. */
  async getProfile(userId: number): Promise<AvailabilityProfile> {
    try {
      const row = await this.prisma.filteringConfig.findUnique({
        where: { user_id: userId },
        select: { profile_status: true },
      });
      return this.normalize(row?.profile_status);
    } catch (error) {
      this.logger.error(
        `Profile lookup failed for user ${userId}: ${(error as Error).message}`,
      );
      return 'AVAILABLE';
    }
  }

  /** RF-10, RF-18: persists the selection for the token subject. */
  async setProfile(userId: number, profile: AvailabilityProfile): Promise<AvailabilityProfile> {
    const row = await this.prisma.filteringConfig.upsert({
      where: { user_id: userId },
      create: { user_id: userId, profile_status: profile },
      update: { profile_status: profile },
      select: { profile_status: true },
    });
    this.logger.log(`Availability profile for user ${userId} set to ${row.profile_status}.`);
    return this.normalize(row.profile_status);
  }

  /**
   * RF-19: anything that is not one of the three profiles is treated as AVAILABLE.
   * That is also what makes a legacy row readable after the migration.
   */
  private normalize(value: string | undefined | null): AvailabilityProfile {
    return isAvailabilityProfile(value) ? value : 'AVAILABLE';
  }
}
