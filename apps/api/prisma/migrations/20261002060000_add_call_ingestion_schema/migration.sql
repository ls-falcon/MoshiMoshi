-- Spec 004 RF-1, RF-2: link an inventory number to its owner.
-- Nullable because a pool row exists before it is handed out; UNIQUE so a user
-- can hold at most one number and a number at most one owner. `User.telnyx_number`
-- stays the authoritative routing link; this is the inventory-side ownership row.
ALTER TABLE "VirtualNumberPool" ADD COLUMN "assigned_to_user_id" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "VirtualNumberPool_assigned_to_user_id_key" ON "VirtualNumberPool"("assigned_to_user_id");

-- AddForeignKey
ALTER TABLE "VirtualNumberPool" ADD CONSTRAINT "VirtualNumberPool_assigned_to_user_id_fkey" FOREIGN KEY ("assigned_to_user_id") REFERENCES "User"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Spec 004 RF-3, RF-5, RF-7, RF-9, RF-10: inbound call session records.
CREATE TABLE "Call" (
    "call_id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "telnyx_call_control_id" TEXT NOT NULL,
    "origin_number" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),
    "duration_seconds" INTEGER NOT NULL DEFAULT 0,
    "final_status" TEXT NOT NULL,
    "calculated_risk_level" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "Call_pkey" PRIMARY KEY ("call_id")
);

-- CreateIndex
-- The unique key is what makes duplicate webhook delivery idempotent (RF-7).
CREATE UNIQUE INDEX "Call_telnyx_call_control_id_key" ON "Call"("telnyx_call_control_id");

-- CreateIndex
CREATE INDEX "Call_user_id_idx" ON "Call"("user_id");

-- CreateIndex
CREATE INDEX "Call_origin_number_idx" ON "Call"("origin_number");

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;
