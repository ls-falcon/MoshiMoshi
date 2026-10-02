import { IsNotEmpty, IsString } from 'class-validator';

/**
 * Opaque refresh token submitted to `POST /auth/refresh` and `POST /auth/logout`
 * (Spec 002 RF-5, RF-11, RF-21).
 *
 * The token is a 256-bit random hex string (Task 4), so it is only validated as
 * a non-empty string. Its authenticity is decided by the hash lookup, never by
 * its shape.
 */
export class RefreshTokenDto {
  @IsNotEmpty({ message: 'El token de actualización es requerido' })
  @IsString({ message: 'El token de actualización debe ser una cadena de texto' })
  refreshToken!: string;
}
