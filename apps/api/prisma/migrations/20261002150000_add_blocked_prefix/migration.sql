-- Spec 007 RF-1, RF-6, RF-13, RF-19: the user-defined prefix blocklist.
--
-- A prefix is always scoped to a country because the country calling code is part
-- of the evaluation key (RF-5). `prefix` holds only the digits *after* that code,
-- which is what lets RF-2 require at least one digit: a row with none would be a
-- blanket country block.
CREATE TABLE "BlockedPrefix" (
    "prefix_id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "country_code" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlockedPrefix_pkey" PRIMARY KEY ("prefix_id")
);

-- CreateIndex
-- RF-6: an identical country+prefix pair cannot be registered twice for a user.
CREATE UNIQUE INDEX "BlockedPrefix_user_id_country_code_prefix_key"
    ON "BlockedPrefix"("user_id", "country_code", "prefix");

-- CreateIndex
-- RF-19: the signaling filter asks for "this user's active prefixes for this
-- country", which this composite index answers without a scan.
CREATE INDEX "BlockedPrefix_user_id_country_code_is_active_idx"
    ON "BlockedPrefix"("user_id", "country_code", "is_active");

-- AddForeignKey
ALTER TABLE "BlockedPrefix" ADD CONSTRAINT "BlockedPrefix_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "User"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Spec 007 RF-11: record which prefix caused a rejection so the call history can
-- explain the decision. Nullable, so "blocked by prefix" stays distinguishable
-- from every other outcome.
ALTER TABLE "Call" ADD COLUMN "blocked_prefix_id" INTEGER;