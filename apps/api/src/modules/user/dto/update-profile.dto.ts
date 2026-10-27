import { IsPersonName } from '../../../common/person-name.decorator';

/**
 * Spec 011 RF-5, RF-6: the editable subset of the profile.
 *
 * Only the names are editable; the email, the assigned virtual number, and the
 * device push token are all server-owned and have no field here, so a client
 * cannot attempt to change them through this endpoint. The validation rule is the
 * same one registration uses, so a name acceptable at sign-up is acceptable here
 * and vice versa.
 */
export class UpdateProfileDto {
  @IsPersonName('El nombre')
  firstName!: string;

  @IsPersonName('Los apellidos', true)
  lastName!: string;
}
