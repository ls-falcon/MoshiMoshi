import {
  AVAILABILITY_PROFILES,
  PROFILE_LABELS,
  isAvailabilityProfile,
  suppressesVoicemailPush,
} from './availability-profile';

describe('availability profiles (Spec 022)', () => {
  it('exposes exactly three profiles (RF-1)', () => {
    expect([...AVAILABILITY_PROFILES]).toEqual(['AVAILABLE', 'BUSY', 'STRICT']);
    expect(isAvailabilityProfile('AVAILABLE')).toBe(true);
    expect(isAvailabilityProfile('BUSY')).toBe(true);
    expect(isAvailabilityProfile('STRICT')).toBe(true);
    expect(isAvailabilityProfile('MEETING')).toBe(false);
    expect(isAvailabilityProfile(undefined)).toBe(false);
  });

  it('describes every profile in Spanish (RF-17)', () => {
    expect(PROFILE_LABELS.AVAILABLE.label).toBe('Disponible');
    expect(PROFILE_LABELS.BUSY.label).toBe('Ocupado');
    expect(PROFILE_LABELS.STRICT.label).toBe('Estricto');
    expect(PROFILE_LABELS.STRICT.description).toContain('buzón');
    expect(Object.isFrozen(PROFILE_LABELS)).toBe(true);
  });

  it('suppresses the voicemail push only in the restricted profiles (RF-7)', () => {
    expect(suppressesVoicemailPush('AVAILABLE')).toBe(false);
    expect(suppressesVoicemailPush('BUSY')).toBe(true);
    expect(suppressesVoicemailPush('STRICT')).toBe(true);
  });
});
