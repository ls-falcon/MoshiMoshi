/**
 * Spec 022: the user's availability profile.
 *
 * Three profiles replace the five values that were never behaviourally defined.
 * Each states what happens to an *unknown* call; whitelisted callers ring and
 * blacklisted numbers are rejected in every one of them.
 */

export type AvailabilityProfile = 'AVAILABLE' | 'BUSY' | 'STRICT';

export const AVAILABILITY_PROFILES: readonly AvailabilityProfile[] = Object.freeze([
  'AVAILABLE',
  'BUSY',
  'STRICT',
]);

/** Spanish labels and what each profile does, shown on the selector (RF-17). */
export const PROFILE_LABELS: Readonly<
  Record<AvailabilityProfile, { label: string; description: string }>
> = Object.freeze({
  AVAILABLE: {
    label: 'Disponible',
    description: 'Las llamadas desconocidas pasan por el asistente y te avisamos.',
  },
  BUSY: {
    label: 'Ocupado',
    description: 'Solo te avisamos si el llamante dice tu nombre. El resto va al buzón.',
  },
  STRICT: {
    label: 'Estricto',
    description: 'Las llamadas desconocidas van directo al buzón, sin sonar.',
  },
});

/** True when the value is one of the three profiles. */
export function isAvailabilityProfile(value: unknown): value is AvailabilityProfile {
  return value === 'AVAILABLE' || value === 'BUSY' || value === 'STRICT';
}

/**
 * True when the profile suppresses a voicemail push (RF-7): both restricted
 * profiles route unknown callers to the mailbox, and a push would undo the point.
 */
export function suppressesVoicemailPush(profile: AvailabilityProfile): boolean {
  return profile === 'BUSY' || profile === 'STRICT';
}
