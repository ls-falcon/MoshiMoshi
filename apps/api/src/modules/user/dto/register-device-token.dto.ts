import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/**
 * The device registration token the app mints with Firebase Cloud Messaging
 * (Spec 009 RF-13, RF-16).
 *
 * The value is opaque to the backend — it is only ever handed to the Firebase
 * Admin SDK — so the only useful validation is that it is a non-empty string.
 * `MaxLength` bounds a field a client controls; FCM tokens are ~150-200 chars,
 * so 4096 is generous without letting the column be filled with arbitrary bulk.
 */
export class RegisterDeviceTokenDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  fcmToken!: string;
}
