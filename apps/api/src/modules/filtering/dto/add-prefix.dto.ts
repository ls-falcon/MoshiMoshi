import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

/**
 * Spec 007 RF-1, RF-20: the add-prefix request body.
 *
 * Validation is deliberately shallow here. The digits-only and country-block
 * rules belong to `validatePrefixInput` in the shared package (RF-2, RF-3), which
 * is the same implementation the mobile form and the service both use. Duplicating
 * them in a DTO would create a second place where the rules could drift, and
 * Constitution §7 requires a single canonical implementation.
 *
 * These decorators only reject shapes no legitimate input can have, so the user
 * sees a Spanish message immediately instead of a round trip.
 */
export class AddPrefixDto {
  /** ISO 3166-1 alpha-2, e.g. `PE`. */
  @IsString({ message: 'El código de país es obligatorio.' })
  @Matches(/^[A-Za-z]{2}$/, {
    message: 'El código de país debe tener 2 letras (ISO 3166-1 alpha-2).',
  })
  countryCode: string;

  /** Leading digits after the country calling code. */
  @IsString({ message: 'El prefijo es obligatorio.' })
  @MinLength(1, { message: 'Ingresa al menos 1 dígito después del código de país.' })
  @MaxLength(15, { message: 'El prefijo no puede superar los 15 dígitos.' })
  prefix: string;
}