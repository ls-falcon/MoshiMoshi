/**
 * Spec 015: the personal allow/block list contract shared by the API and the
 * device (AGENTS.md §2.7).
 *
 * The raw numbers and the entries themselves stay on the device; only the derived
 * membership hash crosses the network (see `hash.ts`).
 */

import { normalizePhoneNumber } from '../phone/normalize';

/** The two personal lists. A number belongs to at most one of them (Spec 015 RF-7). */
export type PersonalListKind = 'ALLOW' | 'BLOCK';

/** Upper bound per list, enforced by the device and by the backend sync (RF-1). */
export const MAX_PERSONAL_LIST_ENTRIES = 1000;

/** One entry as shown to the user: E.164 value, list and the date it was added (RF-2). */
export interface PersonalListEntry {
  phoneNumber: string;
  list: PersonalListKind;
  addedAt: string;
}

/** Errors the list UI is allowed to show. Both messages are Spanish (RF-5). */
export type PersonalListErrorCode = 'INVALID_NUMBER' | 'LIST_FULL';

/** A submitted number, normalized, or the single validation error (RF-5). */
export type ParsedListNumber =
  | { ok: true; e164: string }
  | { ok: false; error: PersonalListErrorCode };

/** Spanish messages for the list errors, so both platforms show the same words. */
export const PERSONAL_LIST_ERROR_MESSAGES: Readonly<
  Record<PersonalListErrorCode, string>
> = Object.freeze({
  INVALID_NUMBER: 'Ingresa un número de teléfono válido.',
  LIST_FULL: `La lista alcanzó el límite de ${MAX_PERSONAL_LIST_ENTRIES} números.`,
});

/** Narrows an unknown value to a list kind, for DTO validation. */
export function isPersonalListKind(value: unknown): value is PersonalListKind {
  return value === 'ALLOW' || value === 'BLOCK';
}

/**
 * Normalizes a submitted number to E.164 (RF-1).
 *
 * `countryHint` is required only for national formats such as `0999999999`; a
 * value already in international form is accepted without it.
 */
export function parseListNumber(
  input: string,
  countryHint?: string,
): ParsedListNumber {
  try {
    return { ok: true, e164: normalizePhoneNumber(input, countryHint) };
  } catch {
    return { ok: false, error: 'INVALID_NUMBER' };
  }
}
