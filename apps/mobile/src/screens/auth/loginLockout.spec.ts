import { LOCKOUT_FALLBACK_SECONDS, lockoutSecondsFromMessage } from './loginLockout';

const LOCKOUT_15 =
  'Tu cuenta está bloqueada temporalmente por demasiados intentos fallidos. Inténtalo de nuevo en 15 minutos.';
const LOCKOUT_1 =
  'Tu cuenta está bloqueada temporalmente por demasiados intentos fallidos. Inténtalo de nuevo en 1 minuto.';

describe('lockoutSecondsFromMessage (RF-16)', () => {
  it('converts the Spanish rounded-up minutes into a countdown of seconds', () => {
    expect(lockoutSecondsFromMessage(LOCKOUT_15)).toBe(900);
    expect(lockoutSecondsFromMessage(LOCKOUT_1)).toBe(60);
  });

  it('returns null for a message that carries no lock duration', () => {
    expect(lockoutSecondsFromMessage('Las credenciales son incorrectas.')).toBeNull();
    expect(lockoutSecondsFromMessage('')).toBeNull();
  });

  it('exposes a one-minute fallback so the countdown is never empty', () => {
    expect(LOCKOUT_FALLBACK_SECONDS).toBe(60);
  });
});
