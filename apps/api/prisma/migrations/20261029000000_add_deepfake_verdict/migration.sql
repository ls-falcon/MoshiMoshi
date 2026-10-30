-- Spec 006: the carrier's deepfake verdict on the screening record.
-- AlterTable
ALTER TABLE "Screening" ADD COLUMN     "deepfake_result" TEXT,
ADD COLUMN     "deepfake_score" DOUBLE PRECISION,
ADD COLUMN     "deepfake_consistency" DOUBLE PRECISION;
