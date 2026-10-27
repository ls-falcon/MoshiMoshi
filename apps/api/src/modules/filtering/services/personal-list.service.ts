import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  derivePersonalListKey,
  hashListedNumber,
  MAX_PERSONAL_LIST_ENTRIES,
  PERSONAL_LIST_ERROR_MESSAGES,
} from '@moshimoshi/shared';
import type { PersonalListKind } from '@moshimoshi/shared';

import { PrismaService } from '../../../prisma/prisma.service';

/** A single delta as the device sends it: a hash, a list and an action. */
export interface PersonalListChange {
  listType: PersonalListKind;
  action: 'ADD' | 'REMOVE';
  numberHash: string;
}

export interface PersonalListSyncResult {
  applied: number;
  entries: Record<PersonalListKind, number>;
}

/**
 * Spec 015 RF-1, RF-11 through RF-13, RF-24: the cloud-side personal lists.
 *
 * The service never sees a phone number. The device derives nothing by itself:
 * it asks for the per-user key this service derives (HKDF from a backend-only
 * master secret), hashes a number locally and sends only that hash. The hash is
 * deterministic per user because signaling has to look up a number it already
 * received with a single equality query; non-reversibility comes from the key,
 * not from a per-row salt.
 *
 * Every write path is a delta. A full-list upload would be larger and no more
 * useful, and the unique `(user_id, number_hash)` index makes an `ADD` an
 * idempotent upsert and a cross-list move a single update.
 */
@Injectable()
export class PersonalListService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /** The per-user HKDF output, exposed only to the authenticated owner. */
  keyForUser(userId: number): string {
    const secret = this.config.get<string>('LIST_HASH_SECRET');
    if (!secret) {
      // Fails closed: without the master secret no key can be derived, so the
      // device must keep evaluating locally instead of syncing under a guess.
      throw new ServiceUnavailableException(
        'La sincronización de listas no está disponible.',
      );
    }

    return derivePersonalListKey(secret, userId);
  }

  /**
   * Applies a delta atomically (RF-12, RF-13).
   *
   * The cap is checked against the **projected** state before anything is
   * written, so a batch that removes entries and adds others is judged by where
   * it ends up, never by an intermediate count. If it would exceed 1,000 the
   * request fails with the shared Spanish message and no row is touched (RF-1).
   */
  async sync(
    userId: number,
    changes: readonly PersonalListChange[],
  ): Promise<PersonalListSyncResult> {
    const projected = await this.project(userId, changes);
    const entries: Record<PersonalListKind, number> = { ALLOW: 0, BLOCK: 0 };
    for (const kind of projected.values()) {
      entries[kind] += 1;
    }

    if (
      entries.ALLOW > MAX_PERSONAL_LIST_ENTRIES ||
      entries.BLOCK > MAX_PERSONAL_LIST_ENTRIES
    ) {
      throw new BadRequestException(PERSONAL_LIST_ERROR_MESSAGES.LIST_FULL);
    }

    if (changes.length > 0) {
      await this.prisma.$transaction(async (tx) => {
        for (const change of changes) {
          if (change.action === 'ADD') {
            await tx.listMembership.upsert({
              where: {
                user_id_number_hash: {
                  user_id: userId,
                  number_hash: change.numberHash,
                },
              },
              create: {
                user_id: userId,
                list_type: change.listType,
                number_hash: change.numberHash,
              },
              // An upsert covers both a re-add (no-op) and a move between lists,
              // preserving the original created_at (RF-7).
              update: { list_type: change.listType },
            });
          } else {
            await tx.listMembership.deleteMany({
              where: {
                user_id: userId,
                number_hash: change.numberHash,
                // Removing from a list the number is not in is a no-op, so a
                // retried delta cannot delete the opposite list's entry.
                list_type: change.listType,
              },
            });
          }
        }
      });
    }

    return { applied: changes.length, entries };
  }

  /**
   * Spec 015 Task 4: is this number in the given list?
   *
   * Hashes on the backend with the same derived key the device used, then
   * performs one indexed equality lookup. `e164` is expected to be normalized
   * already; the signaling path works with the canonical value from the provider.
   */
  async membership(
    userId: number,
    e164: string,
    kind: PersonalListKind,
  ): Promise<boolean> {
    const row = await this.prisma.listMembership.findUnique({
      where: {
        user_id_number_hash: {
          user_id: userId,
          number_hash: hashListedNumber(this.keyForUser(userId), e164),
        },
      },
      select: { list_type: true },
    });

    return row?.list_type === kind;
  }

  /**
   * Replays the delta against a `numberHash -> list` map without touching the
   * database, which is what makes the cap a final-state check.
   */
  private async project(
    userId: number,
    changes: readonly PersonalListChange[],
  ): Promise<Map<string, PersonalListKind>> {
    const rows = await this.prisma.listMembership.findMany({
      where: { user_id: userId },
      select: { number_hash: true, list_type: true },
    });

    const state = new Map<string, PersonalListKind>(
      rows.map((row) => [row.number_hash, row.list_type]),
    );

    for (const change of changes) {
      if (change.action === 'ADD') {
        state.set(change.numberHash, change.listType);
      } else if (state.get(change.numberHash) === change.listType) {
        state.delete(change.numberHash);
      }
    }

    return state;
  }
}
