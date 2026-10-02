/**
 * Client-side validation for the sign-in form (RF-15, RF-21).
 *
 * Mirrors `SignInDto`: the email must be present and well formed, and the
 * password must only be present. No length policy is applied, because the
 * account may have been created before any such rule and a policy error would
 * disclose more than the uniform invalid-credentials response (RF-8).
 */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface LoginInput {
  email: string;
  password: string;
}

export interface LoginErrors {
  email?: string;
  password?: string;
}

export interface LoginValidation {
  valid: boolean;
  errors: LoginErrors;
  payload?: LoginInput;
}

export function validateLoginInput(input: LoginInput): LoginValidation {
  const email = input.email.trim();
  const password = input.password;
  const errors: LoginErrors = {};

  if (email.length === 0) {
    errors.email = 'El correo electrónico es requerido';
  } else if (!EMAIL_PATTERN.test(email)) {
    errors.email = 'El correo electrónico debe tener un formato válido';
  }

  if (password.length === 0) {
    errors.password = 'La contraseña es requerida';
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors };
  }

  return { valid: true, errors, payload: { email, password } };
}
