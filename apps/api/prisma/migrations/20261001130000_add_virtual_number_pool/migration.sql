-- CreateTable
CREATE TABLE "VirtualNumberPool" (
    "number_id" SERIAL NOT NULL,
    "phone_number" TEXT NOT NULL,
    "is_assigned" BOOLEAN NOT NULL DEFAULT false,
    "assigned_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VirtualNumberPool_pkey" PRIMARY KEY ("number_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VirtualNumberPool_phone_number_key" ON "VirtualNumberPool"("phone_number");

-- A number already handed to a user must never be handed out twice. The compare
-- -and-swap in VerificationNumberAssignmentService relies on is_assigned being
-- filterable, so the index also covers the unassigned lookup.
CREATE INDEX "VirtualNumberPool_is_assigned_idx" ON "VirtualNumberPool"("is_assigned");
