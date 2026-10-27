/**
 * Spec 015 RF-13: the local outbox that carries list edits to the API.
 *
 * One row per number holds the **latest** change, because that is all the cloud
 * needs: adding and then removing a number nets a removal, and removing then
 * re-adding nets the add. Collapsing here keeps a long offline period from
 * producing an unbounded queue, and it means a successful drain can delete the
 * rows it sent without worrying about action ordering.
 */

import type { SqliteExecutor } from '../database/database';
import { PENDING_LIST_SYNC_TABLE } from '../database/schema';

export type OutboxAction = 'ADD' | 'REMOVE';

export interface PendingListChange {
  pendingId: number;
  userId: number;
  phoneNumber: string;
  listType: 'ALLOW' | 'BLOCK';
  action: OutboxAction;
  createdAt: string;
}

/**
 * Records the newest pending change for one number.
 *
 * The previous row for the same number is replaced rather than appended, so the
 * table holds at most one operation per listed number.
 */
export async function enqueuePendingListChange(
  db: SqliteExecutor,
  userId: number,
  phoneNumber: string,
  listType: 'ALLOW' | 'BLOCK',
  action: OutboxAction,
  now: Date = new Date(),
): Promise<void> {
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `DELETE FROM ${PENDING_LIST_SYNC_TABLE} WHERE user_id = ? AND phone_number = ?`,
      [userId, phoneNumber],
    );
    await db.runAsync(
      `INSERT INTO ${PENDING_LIST_SYNC_TABLE} ` +
        '(user_id, phone_number, list_type, action, created_at) VALUES (?, ?, ?, ?, ?)',
      [userId, phoneNumber, listType, action, now.toISOString()],
    );
  });
}

/** The oldest pending changes for one user, up to `limit`. */
export async function readPendingListChanges(
  db: SqliteExecutor,
  userId: number,
  limit: number,
): Promise<PendingListChange[]> {
  const rows = await db.getAllAsync<{
    pending_id: number;
    user_id: number;
    phone_number: string;
    list_type: 'ALLOW' | 'BLOCK';
    action: OutboxAction;
    created_at: string;
  }>(
    `SELECT pending_id, user_id, phone_number, list_type, action, created_at ` +
      `FROM ${PENDING_LIST_SYNC_TABLE} WHERE user_id = ? ` +
      `ORDER BY pending_id ASC LIMIT ?`,
    [userId, limit],
  );

  return rows.map((row) => ({
    pendingId: row.pending_id,
    userId: row.user_id,
    phoneNumber: row.phone_number,
    listType: row.list_type,
    action: row.action,
    createdAt: row.created_at,
  }));
}

/** Removes exactly the rows a successful drain sent. */
export async function deletePendingListChanges(
  db: SqliteExecutor,
  pendingIds: readonly number[],
): Promise<void> {
  if (pendingIds.length === 0) {
    return;
  }

  const placeholders = pendingIds.map(() => '?').join(', ');
  await db.runAsync(
    `DELETE FROM ${PENDING_LIST_SYNC_TABLE} WHERE pending_id IN (${placeholders})`,
    [...pendingIds],
  );
}
