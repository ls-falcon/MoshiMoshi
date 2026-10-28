import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsISO8601, IsOptional } from 'class-validator';
import { EXCEPTION_DURATION_MINUTES } from '@moshimoshi/shared';
import type { ExceptionDurationMinutes, ExceptionMode } from '@moshimoshi/shared';

/**
 * Spec 020 RF-1, RF-2: the activation request.
 *
 * The two values are closed sets, so `@IsIn` states the contract in one place
 * and a client cannot invent a duration or a mode. Validation messages are
 * Spanish because they are shown verbatim in the mobile screen (RF-17); the
 * stored values stay English.
 */
export class ActivateExceptionDto {
  @ApiProperty({
    enum: ['DIRECT_RING', 'BASIC_SCREENING'],
    description: 'Cómo tratar las llamadas desconocidas durante la excepción.',
  })
  @IsIn(['DIRECT_RING', 'BASIC_SCREENING'], {
    message: 'El modo debe ser DIRECT_RING o BASIC_SCREENING.',
  })
  mode!: ExceptionMode;

  @ApiProperty({
    enum: [...EXCEPTION_DURATION_MINUTES],
    description: 'Duración de la excepción en minutos.',
  })
  @IsIn([...EXCEPTION_DURATION_MINUTES], {
    message: 'La duración debe ser 15, 30 o 60 minutos.',
  })
  durationMinutes!: ExceptionDurationMinutes;

  @ApiProperty({
    required: false,
    description:
      'Instante de fin que el dispositivo ya está contando. El backend lo usa tal cual, sin recalcularlo, para que el espejo no alargue la ventana cuando la activación se reintenta tras estar sin conexión.',
  })
  @IsOptional()
  @IsISO8601({}, { message: 'expiresAt debe ser una fecha ISO 8601.' })
  expiresAt?: string;
}
