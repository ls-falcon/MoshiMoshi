-- Spec 015 RF-11, RF-24: the cloud-side membership of a personal allow/block list.
--
-- Only the keyed HMAC of a number is stored, never the number itself. The unique
-- (user_id, number_hash) index enforces "a number belongs to at most one list"
-- and also serves the equality lookup the signaling filter performs; the
-- (user_id, list_type) index serves the 1,000-entry cap count.
CREATE TYPE "PersonalListType" AS ENUM ('ALLOW', 'BLOCK');

CREATE TABLE "ListMembership" (
    "membership_id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "list_type" "PersonalListType" NOT NULL,
    "number_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ListMembership_pkey" PRIMARY KEY ("membership_id")
);

CREATE UNIQUE INDEX "ListMembership_user_id_number_hash_key"
    ON "ListMembership"("user_id", "number_hash");

CREATE INDEX "ListMembership_user_id_list_type_idx"
    ON "ListMembership"("user_id", "list_type");

ALTER TABLE "ListMembership"
    ADD CONSTRAINT "ListMembership_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "User"("user_id")
    ON DELETE CASCADE ON UPDATE CASCADE;
