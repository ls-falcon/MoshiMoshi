import { validateLoginInput } from './loginValidation';

const base = {
  email: 'user@example.com',
  password: 'correct horse battery',
};

describe('validateLoginInput', () => {
  it('accepts a valid submission and returns the trimmed payload (RF-15)', () => {
    const result = validateLoginInput(base);

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual({});
    expect(result.payload).toEqual(base);
  });

  it('trims surrounding whitespace from the email', () => {
    const result = validateLoginInput({ ...base, email: '  user@example.com  ' });

    expect(result.payload?.email).toBe('user@example.com');
  });

  it('accepts a password shorter than eight characters (RF-8)', () => {
    // Sign-in must accept whatever the account was created with; a policy error
    // here would disclose more than the uniform invalid-credentials outcome.
    expect(validateLoginInput({ ...base, password: 'short' }).valid).toBe(true);
  });

  it('reports a missing email in Spanish', () => {
    expect(validateLoginInput({ ...base, email: '' }).errors.email).toBe(
      'El correo electrónico es requerido',
    );
  });

  it('reports a malformed email in Spanish', () => {
    expect(validateLoginInput({ ...base, email: 'not-an-email' }).errors.email).toBe(
      'El correo electrónico debe tener un formato válido',
    );
  });

  it('reports a missing password in Spanish', () => {
    expect(validateLoginInput({ ...base, password: '' }).errors.password).toBe(
      'La contraseña es requerida',
    );
  });

  it('returns every invalid field at once and no payload', () => {
    const result = validateLoginInput({ email: 'bad', password: '' });

    expect(result.valid).toBe(false);
    expect(Object.keys(result.errors).sort()).toEqual(['email', 'password']);
    expect(result.payload).toBeUndefined();
  });
});
