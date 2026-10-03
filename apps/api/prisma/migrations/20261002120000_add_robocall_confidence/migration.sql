-- Spec 006 RF-4: record the confidence that justified a robocall termination.
--
-- Nullable on purpose. NULL means "this call was never acoustically scored",
-- which covers a phantom-silence hangup (Spec 005) and a caller hangup. Keeping
-- that distinct from a scored value is what lets the history show *why* a call
-- ended rather than only that it did. A Float rather than reusing the integer
-- `calculated_risk_level`, because a confidence between 0 and 1 must not be
-- silently rounded to 0 or 1.
ALTER TABLE "Call" ADD COLUMN "robocall_confidence" DOUBLE PRECISION;
