-- AlterTable
ALTER TABLE "Voicemail" ADD COLUMN     "recording_id" TEXT,
ADD COLUMN     "recording_url" TEXT,
ADD COLUMN     "downloaded_at" TIMESTAMP(3),
ALTER COLUMN "download_status" SET DEFAULT 'PENDING_DOWNLOAD';
