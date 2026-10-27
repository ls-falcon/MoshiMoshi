import * as SecureStore from 'expo-secure-store';
import type { UserProfile } from '@moshimoshi/shared';

/**
 * Local cache of the account profile, so the assigned virtual number survives a
 * cold start and is visible with no network coverage (AGENTS.md 2.1, 11.5).
 *
 * The backend stays the source of truth: the cached copy is shown first and then
 * refreshed from `GET /users/me`, so a reassigned number never stays stale. It is
 * a small key/value blob rather than a SQLite table, because it is never on the
 * incoming-call path that the local engine must answer in under 5 ms.
 *
 * Entries are keyed by user id and the loader re-checks that the stored profile
 * belongs to that same user, so one account's number can never be shown under
 * another account on a shared device.
 */

const PROFILE_CACHE_PREFIX = 'moshimoshi.profile.';

export function profileCacheKey(userId: number): string {
  return `${PROFILE_CACHE_PREFIX}${userId}`;
}

/** Narrowing guard so a corrupt or foreign blob cannot masquerade as a profile. */
function isUserProfile(value: unknown): value is UserProfile {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.userId === 'number' &&
    typeof candidate.email === 'string' &&
    typeof candidate.firstName === 'string' &&
    typeof candidate.lastName === 'string' &&
    (candidate.telnyxNumber === null || typeof candidate.telnyxNumber === 'string')
  );
}

/** Stores the last known profile under its owner's key. */
export async function saveCachedProfile(profile: UserProfile): Promise<void> {
  await SecureStore.setItemAsync(profileCacheKey(profile.userId), JSON.stringify(profile));
}

/**
 * Returns the cached profile for `userId`, or `null` when absent, unreadable, or
 * belonging to a different user.
 */
export async function loadCachedProfile(userId: number): Promise<UserProfile | null> {
  const raw = await SecureStore.getItemAsync(profileCacheKey(userId));
  if (raw === null) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    return isUserProfile(parsed) && parsed.userId === userId ? parsed : null;
  } catch {
    return null;
  }
}

/** Forgets the cached profile for `userId`, for a sign-out or a forced reset. */
export async function clearCachedProfile(userId: number): Promise<void> {
  await SecureStore.deleteItemAsync(profileCacheKey(userId));
}
