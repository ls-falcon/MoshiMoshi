-- CreateEnum
CREATE TYPE "PhoneNumberCategory" AS ENUM ('SPAM', 'TELEMARKETING', 'DEBT_COLLECTION', 'PHISHING_SCAM', 'OFFICIAL_ENTITY', 'VERIFIED_SAFE', 'UNIDENTIFIED');

-- AlterTable
ALTER TABLE "Call" ADD COLUMN     "carrier_name" TEXT,
ADD COLUMN     "line_type" TEXT,
ADD COLUMN     "risk_level" TEXT,
ADD COLUMN     "risk_score" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "PhoneNumber" (
    "phone_number_id" SERIAL NOT NULL,
    "phone_number" TEXT NOT NULL,
    "category" "PhoneNumberCategory" NOT NULL DEFAULT 'UNIDENTIFIED',
    "total_reports" INTEGER NOT NULL DEFAULT 0,
    "risk_score" INTEGER NOT NULL DEFAULT 0,
    "carrier" TEXT,
    "line_type" TEXT,
    "last_reported_at" TIMESTAMP(3),

    CONSTRAINT "PhoneNumber_pkey" PRIMARY KEY ("phone_number_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PhoneNumber_phone_number_key" ON "PhoneNumber"("phone_number");
