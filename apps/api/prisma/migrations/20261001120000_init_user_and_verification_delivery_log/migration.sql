-- CreateTable
CREATE TABLE "User" (
    "user_id" SERIAL NOT NULL,
    "telnyx_number" TEXT,
    "destination_personal_number" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_verified" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "User_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "VerificationDeliveryLog" (
    "log_id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "telnyx_verification_id" TEXT,
    "channel" TEXT NOT NULL DEFAULT 'SMS',
    "status" TEXT NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VerificationDeliveryLog_pkey" PRIMARY KEY ("log_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_telnyx_number_key" ON "User"("telnyx_number");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "VerificationDeliveryLog_user_id_idx" ON "VerificationDeliveryLog"("user_id");

-- AddForeignKey
ALTER TABLE "VerificationDeliveryLog" ADD CONSTRAINT "VerificationDeliveryLog_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;
