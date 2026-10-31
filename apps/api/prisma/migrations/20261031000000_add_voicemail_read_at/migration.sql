-- Spec 022 RF-7: the inbox badge needs to know whether a message was opened.
-- Existing rows start unread, which is correct: under this model the user has
-- never opened them.
-- AlterTable
ALTER TABLE "Voicemail" ADD COLUMN     "read_at" TIMESTAMP(3);
