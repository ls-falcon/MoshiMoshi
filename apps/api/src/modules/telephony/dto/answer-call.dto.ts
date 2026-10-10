import { IsNotEmpty, IsString } from 'class-validator';

/**
 * Spec 009 RF-5, RF-11: the Answer action body.
 *
 * The device reports its own WebRTC leg and the ephemeral token it was issued for
 * the call. Both are required: `VoiceBridgeService` refuses to act without a
 * validated token and without a leg id, so accepting an empty value here would
 * only move a guaranteed rejection further down the request.
 *
 * No `userId` is accepted. The subject of the verified access token is the only
 * identity that may settle an offer (RF-27), so a body-supplied id would be an
 * authorization bypass.
 */
export class AnswerCallDto {
  /** The WebRTC leg id the device placed for this call. */
  @IsString({ message: 'El identificador de la conexión es obligatorio.' })
  @IsNotEmpty({ message: 'El identificador de la conexión es obligatorio.' })
  userLegId: string;

  /** A Spec 003 ephemeral telephony token. */
  @IsString({ message: 'El token de telefonía es obligatorio.' })
  @IsNotEmpty({ message: 'El token de telefonía es obligatorio.' })
  ephemeralToken: string;
}
