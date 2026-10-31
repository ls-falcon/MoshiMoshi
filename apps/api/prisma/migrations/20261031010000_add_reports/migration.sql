-- Spec 023: collaborative post-call reporting.
-- CreateEnum value: a legitimate delivery/service number, positive like VERIFIED_SAFE.
ALTER TYPE "PhoneNumberCategory" ADD VALUE 'DELIVERY';

-- CreateTable
CREATE TABLE "Report" (
    "report_id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "phone_number" TEXT NOT NULL,
    "reported_category" TEXT NOT NULL,
    "comment" TEXT NOT NULL DEFAULT '',
    "reported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Report_pkey" PRIMARY KEY ("report_id")
);

-- CreateIndex: one report per account per number, enforced by the database.
CREATE UNIQUE INDEX "Report_user_id_phone_number_key" ON "Report"("user_id", "phone_number");

-- CreateIndex: the aggregation reads a number's reports by window.
CREATE INDEX "Report_phone_number_reported_at_idx" ON "Report"("phone_number", "reported_at");

-- AddForeignKey
ALTER TABLE "Report" ADD CONSTRAINT "Report_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Report" ADD CONSTRAINT "Report_phone_number_fkey" FOREIGN KEY ("phone_number") REFERENCES "PhoneNumber"("phone_number") ON DELETE CASCADE ON UPDATE CASCADE;
