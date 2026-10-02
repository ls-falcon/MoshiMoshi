import { IsEmail, IsString, Matches } from 'class-validator';

/**
 * RF-12/RF-25: the code is forwarded to Telnyx verbatim and is never stored, so
 * this DTO exists only to reject obvious junk before the outbound call.
 */
export class VerifyCodeDto {
  @IsEmail({}, { message: 'El correo electrónico no es válido' })
  email!: string;

  @IsString({ message: 'El código de verificación es obligatorio' })
  @Matches(/^[0-9]{6}$/, { message: 'El código de verificación debe tener 6 dígitos' })
  code!: string;
}
