-- AlterTable
ALTER TABLE "ReferralPartner" ADD COLUMN "notifyOwner" BOOLEAN NOT NULL DEFAULT true;

-- Albert's referrals don't need an email to the pipeline owner.
UPDATE "ReferralPartner" SET "notifyOwner" = false WHERE "name" ILIKE 'albert%';
