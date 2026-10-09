import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../../../prisma/prisma.service';

/**
 * The exact subset of Prisma the allocation needs. Declaring it structurally
 * rather than as `Prisma.TransactionClient` lets the caller hand in the live
 * transaction handle from `$transaction` while keeping the plain `PrismaService`
 * (same delegates) valid as the default.
 */
export type VirtualNumberStore = Pick<PrismaService, 'user' | 'virtualNumberPool'>;

/** The user already owns a number; Spec 004 RF-2 allows at most one. */
export const VIRTUAL_NUMBER_ALREADY_ASSIGNED_MESSAGE =
  'Ya tienes un número virtual asignado.';

/**
 * No inventory left. Wording is deliberately actionable and carries no internal
 * detail, so it is safe to surface directly to a client (RF-17).
 */
export const NO_VIRTUAL_NUMBER_AVAILABLE_MESSAGE =
  'No hay números virtuales disponibles en este momento. Inténtalo más tarde.';

/** The compare-and-swap lost a race with another allocation. Retryable. */
export const VIRTUAL_NUMBER_CLAIM_RACE_MESSAGE =
  'No se pudo asignar el número virtual. Inténtalo de nuevo.';

export const VIRTUAL_NUMBER_USER_NOT_FOUND_MESSAGE = 'Usuario no encontrado.';

/**
 * Spec 004 RF-1, RF-2: the single place an inventory number is handed to a user.
 *
 * Allocation is a compare-and-swap: the candidate is read with
 * `is_assigned: false` and the update re-asserts that predicate, so if another
 * transaction claimed the row in between, `count` is 0 and no number is
 * double-assigned. Callers that must be atomic with other writes (the
 * verification flow) pass their transaction handle as `store`, so the pool claim
 * and `User.telnyx_number` land together or not at all.
 *
 * `User.telnyx_number` is written here because it is the authoritative routing
 * link (AGENTS.md §5); `VirtualNumberPool.assigned_to_user_id` records the
 * inventory-side ownership and its unique index is the database-level guarantee
 * that neither a user nor a number appears twice.
 */
@Injectable()
export class VirtualNumberService {
  constructor(private readonly prisma: PrismaService) {}

  async assignVirtualNumberToUser(
    userId: number,
    store?: VirtualNumberStore,
  ): Promise<string> {
    const db = store ?? this.prisma;

    const user = await db.user.findFirst({ where: { user_id: userId } });
    if (!user) {
      throw new NotFoundException(VIRTUAL_NUMBER_USER_NOT_FOUND_MESSAGE);
    }

    // RF-2: one number per user. Checked before touching the pool so a repeat
    // call cannot burn a second inventory entry.
    if (user.telnyx_number) {
      throw new ConflictException(VIRTUAL_NUMBER_ALREADY_ASSIGNED_MESSAGE);
    }

    const candidate = await db.virtualNumberPool.findFirst({
      where: { is_assigned: false },
      orderBy: { number_id: 'asc' },
    });
    if (!candidate) {
      throw new ServiceUnavailableException(NO_VIRTUAL_NUMBER_AVAILABLE_MESSAGE);
    }

    const claimed = await db.virtualNumberPool.updateMany({
      where: { number_id: candidate.number_id, is_assigned: false },
      data: {
        is_assigned: true,
        assigned_at: new Date(),
        assigned_to_user_id: userId,
      },
    });
    if (claimed.count !== 1) {
      throw new ConflictException(VIRTUAL_NUMBER_CLAIM_RACE_MESSAGE);
    }

    await db.user.update({
      where: { user_id: userId },
      data: { telnyx_number: candidate.phone_number },
    });

    return candidate.phone_number;
  }

  /**
   * Returns a user's number to the pool so it can be handed out again.
   *
   * The counterpart to {@link assignVirtualNumberToUser}, and a trap worth naming:
   * `VirtualNumberPool.assigned_to_user_id` is declared `onDelete: SetNull`, so
   * deleting a user row clears the *ownership* column but leaves `is_assigned`
   * true. The number then looks taken forever while belonging to nobody, and the
   * pool shrinks by one per deleted account with no way back.
   *
   * This stopped mattering on 2026-10-05, because the only deletion paths were
   * the unverified-account cleanup and the registration overwrite, and both
   * disappeared with SMS verification. The method still exists and is tested: the
   * next feature that deletes an account will hit this, and finding it then would
   * be far more expensive than having it ready.
   *
   * @returns true when a row was actually released.
   */
  async releaseNumberForUser(userId: number): Promise<boolean> {
    const released = await this.prisma.virtualNumberPool.updateMany({
      where: { assigned_to_user_id: userId, is_assigned: true },
      data: { is_assigned: false, assigned_to_user_id: null, assigned_at: null },
    });

    return released.count > 0;
  }
}
