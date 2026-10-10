-- Spec 009 RF-16: the Firebase Cloud Messaging registration token of the single
-- device this user's takeover prompts are pushed to.
--
-- Nullable on purpose: an unregistered device is exactly the "no push token"
-- case, and that is what makes an offer undeliverable (RF-9, RF-16) instead of
-- holding the caller for the full 15-second window.
ALTER TABLE "User" ADD COLUMN "fcm_token" TEXT;
