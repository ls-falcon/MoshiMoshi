import type { SqliteExecutor } from '../database/database';
import { decideLocalCall } from './local-call-decision';

/**
 * Spec 020 RF-5, RF-6, RF-7: the local precedence with and without a window.
 *
 * The database double answers by table, so each test states the device's data and
 * asserts the verdict, which is exactly the contract the native screening service
 * will consume.
 */

const CALLER = '+51149876543';
const CONTACT = '+51987654321';
const BLOCKED = '+51911111111';
const NOW = new Date('2026-10-27T12:00:00.000Z');

function fakeDb(options: {
  allow?: string[];
  block?: string[];
  prefix?: { blockedNumber: string; countryCode: string; prefix: string } | null;
  exception?: {
    mode: 'DIRECT_RING' | 'BASIC_SCREENING';
    expiresAt: string;
  } | null;
} = {}): SqliteExecutor {
  const allow = options.allow ?? [];
  const block = options.block ?? [];

  return {
    execAsync: async () => undefined,
    runAsync: async () => undefined,
    withTransactionAsync: async <T,>(fn: () => Promise<T>) => fn(),
    getAllAsync: async <T,>(sql: string, params: unknown[] = []) => {
      const number = params[0] as string | undefined;

      if (sql.includes('LOCAL_WHITELIST')) {
        return (number !== undefined && allow.includes(number) ? [{ present: 1 }] : []) as T[];
      }
      if (sql.includes('LOCAL_BLACKLIST')) {
        return (number !== undefined && block.includes(number) ? [{ present: 1 }] : []) as T[];
      }
      if (sql.includes('LOCAL_FILTER_EXCEPTION')) {
        if (!options.exception) {
          return [] as T[];
        }
        return [
          {
            exception_mode: options.exception.mode,
            exception_started_at: NOW.toISOString(),
            exception_expires_at: options.exception.expiresAt,
            profile_status_before: 'AVAILABLE',
            silence_filter_before: 0,
            synced_at: NOW.toISOString(),
          },
        ] as T[];
      }
      if (sql.includes('LOCAL_BLOCKED_PREFIX')) {
        if (!options.prefix) {
          return [] as T[];
        }
        return [
          {
            prefix_id: 1,
            country_code: options.prefix.countryCode,
            prefix: options.prefix.prefix,
            blocked_number: options.prefix.blockedNumber,
          },
        ] as T[];
      }
      return [] as T[];
    },
  };
}

function inFifteenMinutes() {
  return new Date(NOW.getTime() + 15 * 60_000).toISOString();
}

describe('local call decision with a temporary exception (Spec 020)', () => {
  it('screens an unknown number when nothing else applies', async () => {
    const decision = await decideLocalCall(fakeDb(), CALLER, NOW);

    expect(decision).toEqual({ action: 'SCREEN', mode: null });
  });

  it('rejects a blocked prefix when no window is active', async () => {
    const decision = await decideLocalCall(
      fakeDb({
        prefix: { blockedNumber: '+5114', countryCode: 'PE', prefix: '14' },
      }),
      CALLER,
      NOW,
    );

    expect(decision.action).toBe('BLOCK_PREFIX');
  });

  it('bypasses the blocked prefix while a DIRECT_RING window is active (RF-6)', async () => {
    const decision = await decideLocalCall(
      fakeDb({
        prefix: { blockedNumber: '+5114', countryCode: 'PE', prefix: '14' },
        exception: { mode: 'DIRECT_RING', expiresAt: inFifteenMinutes() },
      }),
      CALLER,
      NOW,
    );

    expect(decision).toEqual({ action: 'DIRECT_RING', reason: 'EXCEPTION' });
  });

  it('bypasses the blocked prefix and screens without blocking in BASIC_SCREENING (RF-4, RF-6)', async () => {
    const decision = await decideLocalCall(
      fakeDb({
        prefix: { blockedNumber: '+5114', countryCode: 'PE', prefix: '14' },
        exception: { mode: 'BASIC_SCREENING', expiresAt: inFifteenMinutes() },
      }),
      CALLER,
      NOW,
    );

    expect(decision).toEqual({ action: 'SCREEN', mode: 'BASIC_SCREENING' });
  });

  it('still blocks a blacklisted number during the window (RF-5)', async () => {
    const decision = await decideLocalCall(
      fakeDb({
        block: [BLOCKED],
        exception: { mode: 'DIRECT_RING', expiresAt: inFifteenMinutes() },
      }),
      BLOCKED,
      NOW,
    );

    expect(decision.action).toBe('BLOCK_BLACKLIST');
  });

  it('keeps the whitelist ahead of the exception and of prefixes (RF-7)', async () => {
    const decision = await decideLocalCall(
      fakeDb({
        allow: [CONTACT],
        prefix: { blockedNumber: '+5198', countryCode: 'PE', prefix: '98' },
        exception: { mode: 'DIRECT_RING', expiresAt: inFifteenMinutes() },
      }),
      CONTACT,
      NOW,
    );

    expect(decision.action).toBe('ALLOW_CONTACT');
  });

  it('stops relaxing as soon as the device clock passes the expiry (RF-9, RF-10)', async () => {
    const decision = await decideLocalCall(
      fakeDb({
        prefix: { blockedNumber: '+5114', countryCode: 'PE', prefix: '14' },
        exception: { mode: 'DIRECT_RING', expiresAt: new Date(NOW.getTime() - 60_000).toISOString() },
      }),
      CALLER,
      NOW,
    );

    expect(decision.action).toBe('BLOCK_PREFIX');
  });
});
