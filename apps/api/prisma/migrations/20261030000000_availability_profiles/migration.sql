-- Spec 022: three availability profiles replace the five undefined ones, and the
-- silence-filter columns disappear with the VAD pipeline (Spec 005).

-- CreateEnum
CREATE TYPE "FilteringProfileStatus_new" AS ENUM ('AVAILABLE', 'BUSY', 'STRICT');

-- AlterTable: map the deleted values to AVAILABLE before swapping the type.
ALTER TABLE "FilteringConfig" ALTER COLUMN "profile_status" DROP DEFAULT;
ALTER TABLE "FilteringConfig"
  ALTER COLUMN "profile_status" TYPE "FilteringProfileStatus_new"
  USING (
    CASE WHEN "profile_status"::text = 'BUSY' THEN 'BUSY' ELSE 'AVAILABLE' END
  )::"FilteringProfileStatus_new";
ALTER TABLE "FilteringConfig"
  ALTER COLUMN "profile_status_before" TYPE "FilteringProfileStatus_new"
  USING (
    CASE WHEN "profile_status_before"::text = 'BUSY' THEN 'BUSY' ELSE 'AVAILABLE' END
  )::"FilteringProfileStatus_new";

-- DropEnum / rename the replacement back to the original name.
DROP TYPE "FilteringProfileStatus";
ALTER TYPE "FilteringProfileStatus_new" RENAME TO "FilteringProfileStatus";
ALTER TABLE "FilteringConfig" ALTER COLUMN "profile_status" SET DEFAULT 'AVAILABLE';

-- AlterTable: the silence filter has no consumer since Specs 005/006 were superseded.
ALTER TABLE "FilteringConfig"
  DROP COLUMN "silence_filter_active",
  DROP COLUMN "silence_filter_before";
