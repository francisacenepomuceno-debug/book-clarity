-- Where a lead is, what kind of business it is, and its estimated yearly revenue (set by the lead finder).
ALTER TABLE "Lead" ADD COLUMN "state" TEXT;
ALTER TABLE "Lead" ADD COLUMN "trade" TEXT;
ALTER TABLE "Lead" ADD COLUMN "estimatedRevenueCents" INTEGER;
CREATE INDEX "Lead_state_idx" ON "Lead"("state");
