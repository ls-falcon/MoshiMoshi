import { isExceptionActive } from '@moshimoshi/shared';
import type { ExceptionMode } from '@moshimoshi/shared';

import type { SqliteExecutor } from '../database/database';
import { readLocalException } from '../exception/local-exception';
import { findPersonalListVerdict } from './local-list-filter';
import { findBlockedPrefix } from './local-prefix-filter';

/**
 * Spec 020 RF-5, RF-6, RF-7: how the local engine composes the exception with the
 * rules that already existed.
 *
 * The order is the contract, and it is the same order the backend applies at
 * signalling (AGENTS.md §11.12), so a device decision and a cloud decision for
 * the same call cannot disagree:
 *
 * 1. **Whitelist** wins outright and keeps its precedence (RF-7): a known contact
 *    rings even while an exception is active, and even when a blocked prefix
 *    covers the number.
 * 2. **Blacklist** still rejects (RF-5): the exception relaxes filtering for
 *    *unknown* numbers, and the user explicitly blocked this one.
 * 3. **Exception** applies to what is left (RF-6): `DIRECT_RING` rings without the
 *    assistant, `BASIC_SCREENING` screens without ever blocking, and in both modes
 *    a blocked prefix is bypassed.
 * 4. **Blocked prefix** rejects when no window is active.
 *
 * Everything is local, so this is the offline path too (RF-9): the window is read
 * from SQLite and compared against the device clock, never against the network.
 */

export type LocalCallDecision =
  | { action: 'ALLOW_CONTACT' }
  | { action: 'BLOCK_BLACKLIST' }
  | { action: 'BLOCK_PREFIX'; blockedNumber: string; countryCode: string }
  | { action: 'DIRECT_RING'; reason: 'EXCEPTION' }
  | { action: 'SCREEN'; mode: ExceptionMode | null };

export async function decideLocalCall(
  db: SqliteExecutor,
  callerNumber: string,
  now: Date = new Date(),
): Promise<LocalCallDecision> {
  const listVerdict = await findPersonalListVerdict(db, callerNumber);
  if (listVerdict === 'ALLOW') {
    return { action: 'ALLOW_CONTACT' };
  }
  if (listVerdict === 'BLOCK') {
    return { action: 'BLOCK_BLACKLIST' };
  }

  const window = await readLocalException(db, now);

  // An expired or absent row never relaxes anything: `readLocalException` already
  // compared the stored expiry with the device clock.
  if (window !== null) {
    return window.mode === 'DIRECT_RING'
      ? { action: 'DIRECT_RING', reason: 'EXCEPTION' }
      : { action: 'SCREEN', mode: window.mode };
  }

  const prefix = await findBlockedPrefix(db, callerNumber);
  if (prefix !== null) {
    return {
      action: 'BLOCK_PREFIX',
      blockedNumber: prefix.blockedNumber,
      countryCode: prefix.countryCode,
    };
  }

  return { action: 'SCREEN', mode: null };
}

/** True when the window is still counting, for the status surface. */
export async function hasActiveLocalException(
  db: SqliteExecutor,
  now: Date = new Date(),
): Promise<boolean> {
  const window = await readLocalException(db, now);
  if (window === null) {
    return false;
  }
  return isExceptionActive(
    { mode: window.mode, startedAt: window.startedAt, expiresAt: window.expiresAt },
    now,
  );
}
