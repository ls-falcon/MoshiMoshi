-- Spec 001 (amended 2026-11-01): the SMS verification flow is gone.
-- The delivery log only ever recorded dispatch attempts for that flow, and no
-- code path wrote to it after the flow was removed.
DROP TABLE "VerificationDeliveryLog";
