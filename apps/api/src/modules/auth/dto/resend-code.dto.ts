import { IsEmail } from 'class-validator';

export class ResendCodeDto {
  @IsEmail({}, { message: 'El correo electrónico no es válido' })
  email!: string;
}
