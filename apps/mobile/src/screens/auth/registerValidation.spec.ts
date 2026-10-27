import { validateRegistrationInput } from './registerValidation';

const base = {
  email: 'user@example.com',
  firstName: 'Ana',
  lastName: 'Quispe',
  password: 'SecurePassword123',
  countryCode: 'PE',
  telephoneNumber: '999999999',
};

describe('validateRegistrationInput', () => {
  it('accepts a valid national-format submission and returns an E.164 payload', () => {
    const result = validateRegistrationInput(base);

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual({});
    expect(result.payload).toEqual({
      email: 'user@example.com',
      firstName: 'Ana',
      lastName: 'Quispe',
      password: 'SecurePassword123',
      countryCode: 'PE',
      telephoneNumber: '+51999999999',
    });
  });

  it('normalizes an international number regardless of the country hint', () => {
    const result = validateRegistrationInput({
      ...base,
      countryCode: 'US',
      telephoneNumber: '+51 999 999 999',
    });

    expect(result.payload?.telephoneNumber).toBe('+51999999999');
  });

  it('defaults to Peru when no country is supplied', () => {
    const result = validateRegistrationInput({ ...base, countryCode: '' });

    expect(result.valid).toBe(true);
    expect(result.payload?.countryCode).toBe('PE');
    expect(result.payload?.telephoneNumber).toBe('+51999999999');
  });

  it('upper-cases a lower-case country code', () => {
    const result = validateRegistrationInput({
      ...base,
      countryCode: 'mx',
      telephoneNumber: '5512345678',
    });

    expect(result.payload?.countryCode).toBe('MX');
    expect(result.payload?.telephoneNumber).toBe('+525512345678');
  });

  it('trims surrounding whitespace before validating', () => {
    const result = validateRegistrationInput({
      ...base,
      email: '  user@example.com  ',
      firstName: '  Ana  ',
      lastName: '  Quispe  ',
      telephoneNumber: '  999999999  ',
    });

    expect(result.payload?.email).toBe('user@example.com');
    expect(result.payload?.firstName).toBe('Ana');
    expect(result.payload?.lastName).toBe('Quispe');
    expect(result.payload?.telephoneNumber).toBe('+51999999999');
  });

  it('reports a missing first name in Spanish', () => {
    expect(validateRegistrationInput({ ...base, firstName: '' }).errors.firstName).toBe(
      'El nombre es requerido',
    );
  });

  it('reports a whitespace-only last name in Spanish', () => {
    expect(validateRegistrationInput({ ...base, lastName: '   ' }).errors.lastName).toBe(
      'Los apellidos son requeridos',
    );
  });

  it('reports a first name longer than 50 characters in Spanish', () => {
    const result = validateRegistrationInput({ ...base, firstName: 'a'.repeat(51) });

    expect(result.errors.firstName).toBe('El nombre no puede tener más de 50 caracteres');
  });

  it('accepts a name of exactly 50 characters', () => {
    expect(validateRegistrationInput({ ...base, firstName: 'a'.repeat(50) }).valid).toBe(true);
  });

  it('accepts a password of exactly eight characters', () => {
    expect(validateRegistrationInput({ ...base, password: '12345678' }).valid).toBe(true);
  });

  it('reports a missing email in Spanish', () => {
    expect(validateRegistrationInput({ ...base, email: '' }).errors.email).toBe(
      'El correo electrónico es requerido',
    );
  });

  it('reports a malformed email in Spanish', () => {
    expect(validateRegistrationInput({ ...base, email: 'not-an-email' }).errors.email).toBe(
      'El correo electrónico debe tener un formato válido',
    );
  });

  it('reports a missing password in Spanish', () => {
    expect(validateRegistrationInput({ ...base, password: '' }).errors.password).toBe(
      'La contraseña es requerida',
    );
  });

  it('reports a password shorter than eight characters in Spanish', () => {
    expect(validateRegistrationInput({ ...base, password: 'short' }).errors.password).toBe(
      'La contraseña debe tener al menos 8 caracteres',
    );
  });

  it('reports a missing telephone number in Spanish', () => {
    expect(validateRegistrationInput({ ...base, telephoneNumber: '' }).errors.telephoneNumber).toBe(
      'El número telefónico es requerido',
    );
  });

  it('reports an unparseable telephone number in Spanish', () => {
    const result = validateRegistrationInput({ ...base, telephoneNumber: 'invalid-phone' });

    expect(result.errors.telephoneNumber).toBe('El número telefónico es inválido');
  });

  it('returns every invalid field at once and no payload', () => {
    const result = validateRegistrationInput({
      email: 'bad',
      firstName: '',
      lastName: '',
      password: 'x',
      countryCode: 'PE',
      telephoneNumber: 'bad',
    });

    expect(result.valid).toBe(false);
    expect(Object.keys(result.errors).sort()).toEqual([
      'email',
      'firstName',
      'lastName',
      'password',
      'telephoneNumber',
    ]);
    expect(result.payload).toBeUndefined();
  });
});
