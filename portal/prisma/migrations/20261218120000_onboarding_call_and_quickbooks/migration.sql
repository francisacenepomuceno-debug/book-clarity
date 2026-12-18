-- AlterTable
ALTER TABLE "Onboarding" ADD COLUMN     "callHeldAt" TIMESTAMP(3),
ADD COLUMN     "callHeldById" TEXT,
ADD COLUMN     "noShowEventIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "noShowCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "quickbooksInviteEmailedAt" TIMESTAMP(3),
ADD COLUMN     "quickbooksInviteSentAt" TIMESTAMP(3),
ADD COLUMN     "quickbooksDoneAt" TIMESTAMP(3),
ADD COLUMN     "quickbooksDoneKind" TEXT,
ADD COLUMN     "quickbooksDoneById" TEXT;

-- Onboardings that already booked their call before these steps existed carry on exactly as before.
UPDATE "Onboarding"
SET "callHeldAt" = "callBookedAt", "quickbooksDoneAt" = "callBookedAt", "quickbooksDoneKind" = 'LEGACY'
WHERE "callBookedAt" IS NOT NULL;
