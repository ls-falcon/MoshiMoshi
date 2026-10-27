import { applyDecorators } from '@nestjs/common';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';

/**
 * Spec 011 RF-1, RF-6, RF-10: the validation rules for an account holder's name.
 *
 * Registration and the profile update must enforce exactly the same rule, so it
 * lives once here rather than being retyped in two DTOs and drifting. The value
 * is trimmed first (transform runs during plain-to-class before validation), so a
 * name that is only whitespace fails {@link IsNotEmpty} rather than being stored
 * as blank. Case and internal characters are preserved (RF-11): only the leading
 * and trailing whitespace is removed.
 */
export const PERSON_NAME_MAX_LENGTH = 50;

/**
 * Applies the shared name rules to a field. `label` is injected into the Spanish
 * messages so the same rule reports "El nombre..." or "Los apellidos...", and
 * `plural` conjugates the verb so the plural field reads correctly ("Los
 * apellidos son requeridos" rather than "Los apellidos es requerido").
 */
export function IsPersonName(label: string, plural = false) {
  const isString = `${label} ${plural ? 'deben ser' : 'debe ser'} una cadena de texto`;
  const isRequired = `${label} ${plural ? 'son requeridos' : 'es requerido'}`;
  const tooLong = `${label} ${plural ? 'no pueden' : 'no puede'} tener más de ${PERSON_NAME_MAX_LENGTH} caracteres`;

  return applyDecorators(
    Transform(({ value }) => (typeof value === 'string' ? value.trim() : value)),
    IsString({ message: isString }),
    IsNotEmpty({ message: isRequired }),
    MaxLength(PERSON_NAME_MAX_LENGTH, { message: tooLong }),
  );
}
