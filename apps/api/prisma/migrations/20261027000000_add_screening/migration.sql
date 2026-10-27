-- CreateTable
CREATE TABLE "Screening" (
    "screening_id" SERIAL NOT NULL,
    "call_id" INTEGER NOT NULL,
    "tts_user_response" TEXT NOT NULL DEFAULT '',
    "full_transcript" TEXT NOT NULL DEFAULT '',
    "name_match" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Screening_pkey" PRIMARY KEY ("screening_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Screening_call_id_key" ON "Screening"("call_id");

-- AddForeignKey
ALTER TABLE "Screening" ADD CONSTRAINT "Screening_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "Call"("call_id") ON DELETE CASCADE ON UPDATE CASCADE;
