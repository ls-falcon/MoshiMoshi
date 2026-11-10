/**
 * Spec 015 RF-12, RF-13: pushes personal-list edits to the API.
 *
 * The device remains the authority for its own lists: a mutation succeeds as soon
 * as SQLite commits, then the change is written to a local outbox and drained in
 * the background. A network failure therefore never blocks an edit or loses it;
 * the outbox survives an app restart, so an offline change still reaches
 * signaling within five seconds of connectivity returning.
 *
 * The key is fetched per sync batch and cached in memory only. It is never
 * written to SecureStore or to the outbox (Task 3 note).
 */

import { hashListedNumber } from '@moshimoshi/shared';
import type { PersonalListKind } from '@moshimoshi/shared';

import type { PersonalListChange } from '../../api/personal-lists';
import {
  fetchPersonalListKey,
  syncPersonalListChanges,
} from '../../api/personal-lists';
import { loadSession } from '../../auth/session';
import type { StoredSession } from '../../auth/session';
import { getDatabase } from '../database/database';
import type { SqliteExecutor } from '../database/database';
import { openDeviceDatabase } from '../sync/local-prefix-store';
import {
  deletePendingListChanges,
  enqueuePendingListChange,
  readPendingListChanges,
} from './personal-list-outbox';
import type { OutboxAction } from './personal-list-outbox';
import { localPersonalListStore } from './personal-list-store';
import type {
  ListMutationResult,
  PersonalListStore,
} from './personal-list-store';

/** Keep a single request comfortably below the API's 2,000-change bound. */
const BATCH_SIZE = 500;
const RETRY_DELAY_MS = 4_000;
/** Defensive bound: a pathological producer cannot make one flush run forever. */
const MAX_BATCHES = 20;

type SyncSession = Pick<StoredSession, 'userId' | 'accessToken'>;

export interface PersonalListSyncDeps {
  loadSession: () => Promise<SyncSession | null>;
  openDatabase: () => Promise<SqliteExecutor>;
  fetchKey: (accessToken: string) => Promise<string>;
  send: (accessToken: string, changes: PersonalListChange[]) => Promise<unknown>;
  /** Schedules another attempt after a failure; injectable so tests stay synchronous. */
  scheduleRetry: (task: () => void) => void;
}

const defaultDeps: PersonalListSyncDeps = {
  loadSession,
  openDatabase: () => getDatabase(openDeviceDatabase),
  fetchKey: fetchPersonalListKey,
  send: syncPersonalListChanges,
  scheduleRetry: (task) => {
    if (retryTimer !== null) {
      return;
    }
    retryTimer = setTimeout(() => {
      retryTimer = null;
      task();
    }, RETRY_DELAY_MS) as unknown as ReturnType<typeof setTimeout>;
    // Node's timer (used by Jest) should never keep the process alive.
    (retryTimer as unknown as { unref?: () => void }).unref?.();
  },
};

let keyCache: { userId: number; key: string } | null = null;
let inFlight: Promise<boolean> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function clearRetry(): void {
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

async function keyFor(deps: PersonalListSyncDeps, session: SyncSession): Promise<string> {
  if (keyCache?.userId !== session.userId) {
    keyCache = {
      userId: session.userId,
      key: await deps.fetchKey(session.accessToken),
    };
  }

  return keyCache.key;
}

/** Collapses the batch by hash, last write wins, before sending. */
function toChanges(
  key: string,
  rows: Awaited<ReturnType<typeof readPendingListChanges>>,
): PersonalListChange[] {
  const byHash = new Map<string, PersonalListChange>();

  for (const row of rows) {
    const numberHash = hashListedNumber(key, row.phoneNumber);
    byHash.set(numberHash, {
      listType: row.listType,
      action: row.action,
      numberHash,
    });
  }

  return [...byHash.values()];
}

async function runFlush(deps: PersonalListSyncDeps): Promise<boolean> {
  const session = await deps.loadSession();
  if (session === null) {
    // Signed out: nothing can be sent and there is nothing to retry. The rows
    // stay for the account that created them.
    return false;
  }

  const db = await deps.openDatabase();
  let sentAny = false;

  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const rows = await readPendingListChanges(db, session.userId, BATCH_SIZE);
    if (rows.length === 0) {
      clearRetry();
      return true;
    }

    const key = await keyFor(deps, session);
    await deps.send(session.accessToken, toChanges(key, rows));
    await deletePendingListChanges(
      db,
      rows.map((row) => row.pendingId),
    );
    sentAny = true;

    if (rows.length < BATCH_SIZE) {
      clearRetry();
      return true;
    }
  }

  // More remains than one flush handles; a later trigger continues the drain.
  return sentAny;
}

/**
 * Drains the outbox once.
 *
 * Resolves `true` when the outbox is empty (or fully drained), `false` when the
 * device is signed out or the request failed. A failure schedules a retry with
 * the default dependencies; tests can pass their own `scheduleRetry`.
 */
export function flushPersonalListSync(
  overrides: Partial<PersonalListSyncDeps> = {},
): Promise<boolean> {
  const custom = Object.keys(overrides).length > 0;
  const deps = { ...defaultDeps, ...overrides };

  const attempt = runFlush(deps).catch(() => {
    deps.scheduleRetry(() => {
      void flushPersonalListSync();
    });
    return false;
  });

  if (custom) {
    return attempt;
  }

  if (inFlight === null) {
    inFlight = attempt.finally(() => {
      inFlight = null;
    });
  }

  return inFlight;
}

/** Test seam: drops the in-memory key and any scheduled retry. */
export function resetPersonalListSyncForTests(): void {
  keyCache = null;
  inFlight = null;
  clearRetry();
}

export interface PersonalListSyncRuntime {
  loadSession: () => Promise<SyncSession | null>;
  openDatabase: () => Promise<SqliteExecutor>;
  flush: () => Promise<boolean>;
}

const defaultRuntime: PersonalListSyncRuntime = {
  loadSession,
  openDatabase: () => getDatabase(openDeviceDatabase),
  flush: () => flushPersonalListSync(),
};

interface PendingWrite {
  phoneNumber: string;
  listType: PersonalListKind;
  action: OutboxAction;
}

async function enqueueAll(
  runtime: PersonalListSyncRuntime,
  writes: readonly PendingWrite[],
): Promise<void> {
  if (writes.length === 0) {
    return;
  }

  try {
    const session = await runtime.loadSession();
    if (session === null) {
      return;
    }
    const db = await runtime.openDatabase();
    for (const write of writes) {
      await enqueuePendingListChange(
        db,
        session.userId,
        write.phoneNumber,
        write.listType,
        write.action,
      );
    }
    void runtime.flush().catch(() => undefined);
  } catch {
    // Best effort: the local edit already succeeded and the list stays usable.
    // The next mutation (or app start) retries the drain, and a change lost from
    // the outbox still leaves the device authoritative for its own evaluation.
  }
}

/**
 * Wraps a local store so every successful mutation is recorded for sync.
 *
 * The wrapper never changes or delays the store's result: a sync failure is not
 * a list failure (RF-12, RF-13).
 */
export function createSyncingPersonalListStore(
  base: PersonalListStore,
  runtime: PersonalListSyncRuntime = defaultRuntime,
): PersonalListStore {
  return {
    list: (kind) => base.list(kind),

    add: async (kind, phoneNumber): Promise<ListMutationResult> => {
      const result = await base.add(kind, phoneNumber);
      if (result.ok) {
        await enqueueAll(runtime, [
          { phoneNumber, listType: kind, action: 'ADD' },
        ]);
      }
      return result;
    },

    update: async (
      kind,
      currentPhoneNumber,
      nextPhoneNumber,
    ): Promise<ListMutationResult> => {
      const result = await base.update(kind, currentPhoneNumber, nextPhoneNumber);
      if (result.ok) {
        const writes: PendingWrite[] = [];
        if (currentPhoneNumber !== nextPhoneNumber) {
          writes.push({
            phoneNumber: currentPhoneNumber,
            listType: kind,
            action: 'REMOVE',
          });
          writes.push({
            phoneNumber: nextPhoneNumber,
            listType: kind,
            action: 'ADD',
          });
        }
        await enqueueAll(runtime, writes);
      }
      return result;
    },

    remove: async (kind, phoneNumber): Promise<void> => {
      await base.remove(kind, phoneNumber);
      await enqueueAll(runtime, [
        { phoneNumber, listType: kind, action: 'REMOVE' },
      ]);
    },

    // Spec 015: display names are device-only, so this never touches the outbox.
    applyDisplayNames: (updates) => base.applyDisplayNames(updates),
  };
}

/** The store the screen uses: local SQLite plus the background outbox. */
export const localSyncedPersonalListStore: PersonalListStore =
  createSyncingPersonalListStore(localPersonalListStore);
