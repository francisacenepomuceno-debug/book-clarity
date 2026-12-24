-- Onboarding owner (who gets the intake and stuck alerts) and when they were last told a client is stuck.
ALTER TABLE "Onboarding" ADD COLUMN "ownerUserId" TEXT,
ADD COLUMN "stuckAlertedAt" TIMESTAMP(3);
