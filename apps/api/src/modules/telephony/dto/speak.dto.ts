import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { SPEECH_MAX_LENGTH } from '@moshimoshi/shared';

/**
 * Spec 021: either a catalogue quick reply or free text.
 *
 * Both fields are optional at the DTO level because exactly one of them is valid;
 * the service refuses a request that carries neither, which is a rule about their
 * combination rather than about either field. The message is Spanish because the
 * screening screen shows it verbatim.
 */
export class SpeakDto {
  @ApiProperty({ required: false, description: 'Identificador de una respuesta rápida.' })
  @IsOptional()
  @IsString()
  quickReplyId?: string;

  @ApiProperty({
    required: false,
    maxLength: SPEECH_MAX_LENGTH,
    description: 'Texto libre que el asistente dirá al interlocutor.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(SPEECH_MAX_LENGTH, {
    message: `El texto no puede superar los ${SPEECH_MAX_LENGTH} caracteres.`,
  })
  text?: string;
}
