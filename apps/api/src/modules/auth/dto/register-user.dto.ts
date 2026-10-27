import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MinLength,
  ValidateBy,
  ValidationOptions,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { SUPPORTED_COUNTRY_CODES, isValidE164, normalizePhoneNumber } from '@moshimoshi/shared';

import { IsPersonName } from '../../../common/person-name.decorator';

/**
 * Country assumed when a client submits a national-format telephone number and
 * does not say which country it is in. Overridable per deployment with the
 * `DEFAULT_COUNTRY_CODE` environment variable (ISO 3166-1 alpha-2).
 */
const FALLBACK_COUNTRY_CODE = 'PE';

/** Digits after the `+`, matching the bounds enforced by `normalizePhoneNumber`. */
const E164_MIN_DIGITS = 2;
const E164_MAX_DIGITS = 15;

/**
 * Resolves the country used to interpret a national-format telephone number.
 *
 * Precedence: the `countryCode` sent with the request, then the
 * `DEFAULT_COUNTRY_CODE` environment variable, then {@link FALLBACK_COUNTRY_CODE}.
 * Read from `process.env` on every call rather than at import time so the value
 * is not frozen before the environment is loaded.
 */
function resolveCountryHint(payloadCountryCode: unknown): string {
  const fromRequest =
    typeof payloadCountryCode === 'string' && payloadCountryCode.trim() !== ''
      ? payloadCountryCode
      : undefined;

  const candidate = fromRequest ?? process.env.DEFAULT_COUNTRY_CODE ?? FALLBACK_COUNTRY_CODE;
  return candidate.trim().toUpperCase();
}

/**
 * Custom class-validator decorator for a strict E.164 phone number.
 *
 * `isValidE164` accepts a single digit, but `normalizePhoneNumber` requires at
 * least two, so a payload that failed normalisation (for example `+1`) could
 * otherwise slip through the transform's raw-value fallback. The digit bounds
 * are re-checked here to keep both helpers in agreement.
 */
function IsE164PhoneNumber(validationOptions?: ValidationOptions) {
  return ValidateBy(
    {
      name: 'isE164PhoneNumber',
      validator: {
        validate: (value: unknown) => {
          if (typeof value !== 'string' || !isValidE164(value)) {
            return false;
          }
          const digits = value.length - 1;
          return digits >= E164_MIN_DIGITS && digits <= E164_MAX_DIGITS;
        },
        defaultMessage: () => 'El número telefónico es inválido',
      },
    },
    validationOptions,
  );
}

export class RegisterUserDto {
  @IsNotEmpty({ message: 'El correo electrónico es requerido' })
  @IsEmail({}, { message: 'El correo electrónico debe tener un formato válido' })
  email!: string;

  /** Spec 011 RF-1: the account holder's first name, trimmed, 1-50 characters. */
  @IsPersonName('El nombre')
  firstName!: string;

  /** Spec 011 RF-1: the account holder's last name, trimmed, 1-50 characters. */
  @IsPersonName('Los apellidos', true)
  lastName!: string;

  @IsNotEmpty({ message: 'La contraseña es requerida' })
  @IsString({ message: 'La contraseña debe ser una cadena de texto' })
  @MinLength(8, { message: 'La contraseña debe tener al menos 8 caracteres' })
  password!: string;

  /**
   * Optional country used only to resolve a national-format number; it is not
   * stored. Omitting it is valid when `telephoneNumber` is already in
   * international format (`+...` or `00...`).
   */
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsOptional()
  @IsString({ message: 'El código de país debe ser una cadena de texto' })
  @IsIn(SUPPORTED_COUNTRY_CODES, { message: 'El código de país no es compatible' })
  countryCode?: string;

  @IsNotEmpty({ message: 'El número telefónico es requerido' })
  @Transform(({ value, obj }) => {
    if (typeof value === 'string' && value.trim().length > 0) {
      try {
        return normalizePhoneNumber(value, resolveCountryHint(obj?.countryCode));
      } catch {
        return value; // return raw value so the validator reports a clean error
      }
    }
    return value;
  })
  @IsE164PhoneNumber({ message: 'El número telefónico es inválido' })
  telephoneNumber!: string;
}
