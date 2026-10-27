/**
 * The signed-in account's public profile, shared by the API and the mobile app.
 *
 * The backend owns `User.telnyx_number` (AGENTS.md 2.1), so the app cannot infer
 * the assigned virtual number locally: after a cold start it re-reads this shape
 * from `GET /users/me` and caches it for offline display.
 */
export interface UserProfile {
  userId: number;
  email: string;
  /** Spec 011: the account holder's first name. Editable from the profile. */
  firstName: string;
  /** Spec 011: the account holder's last name. Editable from the profile. */
  lastName: string;
  /** The assigned virtual number, or `null` while none is assigned yet. */
  telnyxNumber: string | null;
}

/** Spec 011 RF-5: the editable subset of the profile submitted by the client. */
export interface UserProfileUpdate {
  firstName: string;
  lastName: string;
}
