-- Clients signed up outside the portal can be put in the onboarding pipeline by staff.
ALTER TABLE "Onboarding" ADD COLUMN "addedManually" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Onboarding" ADD COLUMN "clientStartedAt" TIMESTAMP(3);
UPDATE "Onboarding" SET "clientStartedAt" = "createdAt";
