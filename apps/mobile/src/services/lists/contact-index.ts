import { Contact, ContactField, requestPermissionsAsync } from 'expo-contacts';

import { parseListNumber } from '@moshimoshi/shared';

/**
 * Spec 015: the device agenda, read once and reused.
 *
 * The import list and the name shown next to a listed number need the same data,
 * and reading every contact on each use is what made the import slow: a bulk
 * `getAllDetails` costs between a few hundred milliseconds and a couple of
 * seconds depending on the agenda size.
 *
 * The index is cached for a short window and refreshed in the background, never
 * on the path that paints a screen, so a stale name is visible for a moment at
 * worst. Names live only here and in the local SQLite column; they are never part
 * of the sync payload.
 */
export interface ContactIndexItem {
  id: string;
  /** The contact's display name, or an empty string when the agenda has none. */
  name: string;
  e164: string;
}

export interface ContactIndex {
  items: readonly ContactIndexItem[];
  /** `e164 -> name`. Numbers without a usable name are absent. */
  names: ReadonlyMap<string, string>;
  loadedAt: number;
}

/**
 * Long enough that opening the lists twice in a row does not read the agenda
 * twice, short enough that a contact created or renamed a moment ago appears on
 * the next visit.
 */
export const CONTACT_INDEX_TTL_MS = 2 * 60_000;

let cache: ContactIndex | null = null;

export function isContactIndexStale(now: number = Date.now()): boolean {
  return cache === null || now - cache.loadedAt > CONTACT_INDEX_TTL_MS;
}

export function getCachedContactIndex(): ContactIndex | null {
  return cache;
}

export function getCachedContactName(e164: string): string | null {
  return cache?.names.get(e164) ?? null;
}

/**
 * Reads the agenda, or returns the cached index while it is fresh.
 *
 * Returns the stale cache when the permission is missing, so the screen keeps
 * showing the names it already knows.
 */
export async function loadContactIndex(): Promise<ContactIndex | null> {
  if (!isContactIndexStale()) {
    return cache;
  }

  const { status } = await requestPermissionsAsync();
  if (status !== 'granted') {
    return cache;
  }

  const contacts = await Contact.getAllDetails([
    ContactField.FULL_NAME,
    ContactField.PHONES,
  ]);

  const seen = new Set<string>();
  const items: ContactIndexItem[] = [];
  const names = new Map<string, string>();

  for (const contact of contacts) {
    const name = (contact.fullName ?? '').trim();
    for (const phone of contact.phones ?? []) {
      const parsed = parseListNumber(phone.number ?? '');
      if (!parsed.ok || seen.has(parsed.e164)) {
        continue;
      }
      seen.add(parsed.e164);
      items.push({ id: `${contact.id}-${parsed.e164}`, name, e164: parsed.e164 });
      if (name.length > 0) {
        names.set(parsed.e164, name);
      }
    }
  }

  cache = { items, names, loadedAt: Date.now() };
  return cache;
}

/** Forces the next `loadContactIndex` to read the agenda again. */
export function invalidateContactIndex(): void {
  cache = null;
}

/** Test seam: drops the cached index. */
export function resetContactIndexForTests(): void {
  cache = null;
}
