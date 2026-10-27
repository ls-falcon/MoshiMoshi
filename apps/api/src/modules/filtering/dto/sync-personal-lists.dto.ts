import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsString,
  Matches,
  ValidateNested,
} from 'class-validator';

import { MAX_PERSONAL_LIST_ENTRIES } from '@moshimoshi/shared';

/**
 * Spec 015 RF-1, RF-11, RF-24: one delta in a list synchronization.
 *
 * There is deliberately no phone-number field. The device hashes locally with
 * the key the API hands it (RF-24), so a request that tries to send a plaintext
 * number is rejected by the global `forbidNonWhitelisted` pipe rather than
 * silently ignored.
 */
export class PersonalListChangeDto {
  @IsIn(['ALLOW', 'BLOCK'], { message: 'La lista debe ser ALLOW o BLOCK.' })
  listType: 'ALLOW' | 'BLOCK';

  @IsIn(['ADD', 'REMOVE'], {
    message: 'La acción debe ser ADD o REMOVE.',
  })
  action: 'ADD' | 'REMOVE';

  /** Lowercase hex HMAC-SHA256 produced with the user's derived key. */
  @IsString({ message: 'El hash del número es obligatorio.' })
  @Matches(/^[0-9a-f]{64}$/, {
    message: 'El hash del número no es válido.',
  })
  numberHash: string;
}

/**
 * Spec 015 RF-12, RF-13: the delta the device pushes after a local change.
 *
 * The array bound is twice the per-list cap because one request may legitimately
 * move every entry between both lists; anything larger cannot describe a state
 * the cap allows and is rejected before any database work.
 */
export class SyncPersonalListsDto {
  @IsArray({ message: 'Los cambios son obligatorios.' })
  @ArrayMinSize(1, { message: 'Envía al menos un cambio.' })
  @ArrayMaxSize(MAX_PERSONAL_LIST_ENTRIES * 2, {
    message: 'La sincronización supera el máximo permitido.',
  })
  @ValidateNested({ each: true })
  @Type(() => PersonalListChangeDto)
  changes: PersonalListChangeDto[];
}
