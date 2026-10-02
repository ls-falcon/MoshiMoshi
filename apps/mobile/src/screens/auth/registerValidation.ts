import {
  COUNTRY_CALLING_CODES,
  SUPPORTED_COUNTRY_CODES,
  normalizePhoneNumber,
} from '@moshimoshi/shared';

/**
 * Client-side mirror of the registration rules enforced by `RegisterUserDto`
 * (RF-20). The device validates first so the user gets immediate Spanish
 * feedback, and the API remains the authority. The messages are identical to
 * the server's on purpose, so a value that passes here cannot be rejected with
 * a different wording on the network leg.
 *
 * The country fallback matches the API's `DEFAULT_COUNTRY_CODE` default (PE).
 */
export const DEFAULT_COUNTRY_CODE = 'PE';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;

export interface RegistrationInput {
  email: string;
  password: string;
  countryCode: string;
  telephoneNumber: string;
}

export interface RegistrationErrors {
  email?: string;
  password?: string;
  telephoneNumber?: string;
}

export interface RegistrationPayload {
  email: string;
  password: string;
  countryCode: string;
  telephoneNumber: string;
}

export interface RegistrationValidation {
  valid: boolean;
  errors: RegistrationErrors;
  payload?: RegistrationPayload;
}

/** Countries the picker offers, in the order the shared registry declares them. */
export const COUNTRY_OPTIONS = SUPPORTED_COUNTRY_CODES.map((code) => ({
  code,
  callingCode: COUNTRY_CALLING_CODES[code],
}));

/**
 * Resolves the country used to interpret a national-format number. An unknown
 * or blank hint falls back to {@link DEFAULT_COUNTRY_CODE} rather than failing,
 * because the number may already be in international format.
 */
function resolveCountryCode(raw: string): string {
  const candidate = raw.trim().toUpperCase();
  return candidate.length > 0 && candidate in COUNTRY_CALLING_CODES
    ? candidate
    : DEFAULT_COUNTRY_CODE;
}

/**
 * Validates the registration form and, when valid, returns the exact payload the
 * API expects: the phone number normalized to E.164 with the shared helper
 * (RF-3, constitution §7), and the country upper-cased.
 */
export function validateRegistrationInput(input: RegistrationInput): RegistrationValidation {
  const email = input.email.trim();
  const password = input.password;
  const telephoneNumber = input.telephoneNumber.trim();
  const countryCode = resolveCountryCode(input.countryCode);

  const errors: RegistrationErrors = {};

  if (email.length === 0) {
    errors.email = 'El correo electrónico es requerido';
  } else if (!EMAIL_PATTERN.test(email)) {
    errors.email = 'El correo electrónico debe tener un formato válido';
  }

  if (password.length === 0) {
    errors.password = 'La contraseña es requerida';
  } else if (password.length < MIN_PASSWORD_LENGTH) {
    errors.password = 'La contraseña debe tener al menos 8 caracteres';
  }

  let normalizedTelephoneNumber: string | undefined;
  if (telephoneNumber.length === 0) {
    errors.telephoneNumber = 'El número telefónico es requerido';
  } else {
    try {
      normalizedTelephoneNumber = normalizePhoneNumber(telephoneNumber, countryCode);
    } catch {
      errors.telephoneNumber = 'El número telefónico es inválido';
    }
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors,
    payload: {
      email,
      password,
      countryCode,
      telephoneNumber: normalizedTelephoneNumber ?? telephoneNumber,
    },
  };
}
