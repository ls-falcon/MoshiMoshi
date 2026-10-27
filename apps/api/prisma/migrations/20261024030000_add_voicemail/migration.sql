-- CreateTable
CREATE TABLE "Voicemail" (
    "voicemail_id" SERIAL NOT NULL,
    "call_id" INTEGER NOT NULL,
    "transcript_text" TEXT NOT NULL DEFAULT '',
    "duration_seconds" INTEGER NOT NULL DEFAULT 0,
    "download_status" TEXT NOT NULL DEFAULT 'PENDING',
    "recorded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Voicemail_pkey" PRIMARY KEY ("voicemail_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Voicemail_call_id_key" ON "Voicemail"("call_id");

-- AddForeignKey
ALTER TABLE "Voicemail" ADD CONSTRAINT "Voicemail_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "Call"("call_id") ON DELETE CASCADE ON UPDATE CASCADE;
