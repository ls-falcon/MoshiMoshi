-- CreateTable
CREATE TABLE "TelephonyTokenLog" (
    "token_log_id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "token_identifier" TEXT NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TelephonyTokenLog_pkey" PRIMARY KEY ("token_log_id")
);

-- CreateIndex
CREATE INDEX "TelephonyTokenLog_user_id_idx" ON "TelephonyTokenLog"("user_id");

-- AddForeignKey
ALTER TABLE "TelephonyTokenLog" ADD CONSTRAINT "TelephonyTokenLog_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;
