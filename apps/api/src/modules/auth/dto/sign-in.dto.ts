import { IsEmail, IsNotEmpty, IsString } from 'class-validator';

/**
 * Credentials submitted to `POST /auth/login` (Spec 002 RF-1, RF-8, RF-21).
 *
 * No minimum password length is enforced here, unlike registration: sign-in must
 * accept whatever the account was created with, and rejecting short strings with
 * a policy error would disclose more than a uniform "invalid credentials"
 * outcome (RF-8). The password is only checked for presence and string type.
 */
export class SignInDto {
  @IsNotEmpty({ message: 'El correo electrónico es requerido' })
  @IsEmail({}, { message: 'El correo electrónico debe tener un formato válido' })
  email!: string;

  @IsNotEmpty({ message: 'La contraseña es requerida' })
  @IsString({ message: 'La contraseña debe ser una cadena de texto' })
  password!: string;
}
