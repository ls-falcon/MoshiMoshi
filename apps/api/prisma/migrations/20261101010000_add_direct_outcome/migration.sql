-- Spec 017 RF-16: direct-ring calls need their three outcomes recorded
-- separately from the generic history status, which collapses decline and
-- timeout into the mailbox handoff.
ALTER TABLE "Call" ADD COLUMN "direct_outcome" TEXT;
