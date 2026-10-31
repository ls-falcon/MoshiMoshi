import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { AVAILABILITY_PROFILES } from '@moshimoshi/shared';
import type { AvailabilityProfile } from '@moshimoshi/shared';

/**
 * Spec 022 RF-1: the profile selection.
 *
 * The set is closed, so `@IsIn` states the contract once and a client cannot
 * invent a fourth profile. The message is Spanish because the screen shows it
 * verbatim.
 */
export class SetProfileDto {
  @ApiProperty({ enum: [...AVAILABILITY_PROFILES], description: 'Perfil de disponibilidad.' })
  @IsIn([...AVAILABILITY_PROFILES], {
    message: 'El perfil debe ser AVAILABLE, BUSY o STRICT.',
  })
  profile!: AvailabilityProfile;
}
