-- Spec 011 RF-2: the account holder's first and last name, captured at
-- registration and editable from the profile.
--
-- Stored NOT NULL with an empty-string default so the migration is safe over any
-- pre-existing row; every account created from here on writes a real value, and a
-- profile update refuses a blank one (RF-3, RF-6). The default is never a valid
-- user-entered state because both the registration DTO and the update DTO reject
-- an empty or whitespace-only name.
ALTER TABLE "User" ADD COLUMN "first_name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "User" ADD COLUMN "last_name" TEXT NOT NULL DEFAULT '';
