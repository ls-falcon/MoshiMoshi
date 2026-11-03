import { BadRequestException, Injectable } from '@nestjs/common';
import {
  composeBlockedNumber,
  resolvePrefixSubsumption,
  validatePrefixInput,
} from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';

/** A prefix as both the API and the device present it. */
export interface BlockedPrefixView {
  prefixId: number;
  countryCode: string;
  prefix: string;
  /** The composed `+{callingCode}{prefix}` the device matches against. */
  blockedNumber: string;
  isDefault: boolean;
  createdAt: string;
}

export interface AddPrefixResult {
  prefix: BlockedPrefixView;
  /** Rows this broader prefix absorbed (RF-8). */
  subsumedIds: number[];
}

/**
 * Spec 007 RF-1, RF-6, RF-7, RF-8, RF-14: the user's prefix blocklist.
 *
 * Subsumption is where the real behaviour lives, and the three rules interact:
 *
 *   - An exact duplicate is rejected (RF-6). It would also look "redundant" under
 *     RF-7, so it is checked first to give the user the accurate message.
 *   - A prefix already covered by a shorter one is rejected (RF-7), because
 *     adding it would change nothing and would clutter their list.
 *   - A broader prefix absorbs the narrower ones it contains (RF-8), so the list
 *     never accumulates a broad rule plus every detail beneath it.
 *
 * Absorbed rows are **deactivated, not deleted**. They are subsumed rather than
 * wrong, and a concurrent read that is already resolving one of them should find
 * a consistent row instead of a missing one. They simply stop appearing in the
 * active list, so the user's view is identical either way.
 */
@Injectable()
export class BlockedPrefixService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * RF-1, RF-6, RF-7, RF-8, RF-14: register a prefix, replacing anything it
   * subsumes, atomically.
   *
   * @throws {BadRequestException} with a Spanish message on duplicate or redundant
   */
  async addPrefix(
    userId: number,
    countryCode: string,
    prefixDigits: string,
  ): Promise<AddPrefixResult> {
    // RF-4: normalize before anything is compared or stored.
    let validated;
    try {
      validated = validatePrefixInput(countryCode, prefixDigits);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }

    const existing = await this.activeRows(userId);

    let resolution;
    try {
      resolution = resolvePrefixSubsumption(
        existing.map((row) => ({
          prefixId: row.prefix_id,
          countryCode: row.country_code,
          prefix: row.prefix,
          isActive: row.is_active,
        })),
        validated.prefix,
        validated.countryCode,
      );
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }

    // One transaction: a caller must never observe a broad rule without the
    // narrower ones deactivated, or the reverse (RF-8, RF-14).
    return this.prisma.$transaction(async (tx) => {
      if (resolution.subsumedIds.length > 0) {
        await tx.blockedPrefix.updateMany({
          where: { prefix_id: { in: resolution.subsumedIds } },
          data: { is_active: false },
        });
      }

      // `upsert` on the natural key, not `create`: deleting a rule only sets
      // `is_active = false`, so the row still occupies the unique
      // `(user_id, country_code, prefix)` slot. Re-adding it must reactivate that
      // row; a plain insert would fail with P2002 (Spec 007 RF-14).
      const created = await tx.blockedPrefix.upsert({
        where: {
          user_id_country_code_prefix: {
            user_id: userId,
            country_code: validated.countryCode,
            prefix: validated.prefix,
          },
        },
        create: {
          user_id: userId,
          country_code: validated.countryCode,
          prefix: validated.prefix,
          is_active: true,
        },
        update: { is_active: true },
      });

      return {
        prefix: this.toView(created),
        subsumedIds: resolution.subsumedIds,
      };
    });
  }

  /** RF-13, RF-15: the user's active rules, newest first. */
  async listPrefixes(userId: number): Promise<BlockedPrefixView[]> {
    const rows = await this.activeRows(userId);
    return rows.map((row) => this.toView(row));
  }

  /**
   * RF-14, RF-17: remove a rule immediately.
   *
   * Scoped to the owner, so a user cannot delete somebody else's rule by
   * guessing its id.
   *
   * @returns true when a row was deactivated, false when it did not belong to
   *   this user or did not exist.
   */
  async deletePrefix(userId: number, prefixId: number): Promise<boolean> {
    const result = await this.prisma.blockedPrefix.updateMany({
      where: { prefix_id: prefixId, user_id: userId, is_active: true },
      data: { is_active: false },
    });

    return result.count > 0;
  }

  /**
   * RF-9, RF-19: the active rules for a user.
   *
   * Read through the `(user_id, country_code, is_active)` composite index rather
   * than loading the table and filtering in memory.
   */
  private async activeRows(userId: number): Promise<
    Array<{
      prefix_id: number;
      country_code: string;
      prefix: string;
      is_default: boolean;
      is_active: boolean;
      created_at: Date;
    }>
  > {
    return this.prisma.blockedPrefix.findMany({
      where: { user_id: userId, is_active: true },
      orderBy: { prefix_id: 'asc' },
    });
  }

  private toView(row: {
    prefix_id: number;
    country_code: string;
    prefix: string;
    is_default: boolean;
    created_at: Date;
  }): BlockedPrefixView {
    return {
      prefixId: row.prefix_id,
      countryCode: row.country_code,
      prefix: row.prefix,
      // The device matches against this composed string, so it is sent rather
      // than recomputed locally and risking the two sides disagreeing (RF-5).
      blockedNumber: composeBlockedNumber(row.country_code, row.prefix),
      isDefault: row.is_default,
      createdAt: row.created_at.toISOString(),
    };
  }
}