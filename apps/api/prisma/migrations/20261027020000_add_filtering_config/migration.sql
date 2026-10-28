-- Spec 020: the filtering configuration and the temporary exception snapshot.
-- CreateEnum
CREATE TYPE "FilteringProfileStatus" AS ENUM ('WORK', 'MEETING', 'REST', 'AVAILABLE', 'CUSTOM');

-- CreateEnum
CREATE TYPE "TemporaryExceptionMode" AS ENUM ('DIRECT_RING', 'BASIC_SCREENING');

-- CreateTable
CREATE TABLE "FilteringConfig" (
    "config_id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "profile_status" "FilteringProfileStatus" NOT NULL DEFAULT 'AVAILABLE',
    "silence_filter_active" BOOLEAN NOT NULL DEFAULT false,
    "temp_exception_active" BOOLEAN NOT NULL DEFAULT false,
    "exception_expires_at" TIMESTAMP(3),
    "exception_started_at" TIMESTAMP(3),
    "exception_mode" "TemporaryExceptionMode",
    "profile_status_before" "FilteringProfileStatus",
    "silence_filter_before" BOOLEAN,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FilteringConfig_pkey" PRIMARY KEY ("config_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FilteringConfig_user_id_key" ON "FilteringConfig"("user_id");

-- AddForeignKey
ALTER TABLE "FilteringConfig" ADD CONSTRAINT "FilteringConfig_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;
