-- Leads: a sales pipeline in front of onboarding, with referral partners and a history per lead.
CREATE TYPE "LeadStage" AS ENUM ('NEW_LEAD', 'PENDING_INTRO', 'DISCOVERY', 'PROPOSAL_SENT', 'COMMITTED', 'NURTURE', 'LOST');
CREATE TYPE "LeadSource" AS ENUM ('MANUAL', 'PARTNER', 'BOT');

CREATE TABLE "ReferralPartner" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "notes" TEXT,
    "executiveId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReferralPartner_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ReferralPartner_name_key" ON "ReferralPartner"("name");

CREATE TABLE "Lead" (
    "id" TEXT NOT NULL,
    "stage" "LeadStage" NOT NULL DEFAULT 'NEW_LEAD',
    "companyName" TEXT,
    "contactName" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "phoneKey" TEXT,
    "website" TEXT,
    "source" "LeadSource" NOT NULL DEFAULT 'MANUAL',
    "sourceTag" TEXT,
    "externalId" TEXT,
    "partnerId" TEXT,
    "ownerUserId" TEXT,
    "lostReason" TEXT,
    "nextFollowUpOn" TIMESTAMP(3),
    "ghlContactId" TEXT,
    "nurtureEnrolledAt" TIMESTAMP(3),
    "committedAt" TIMESTAMP(3),
    "stageChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "commissionShares" JSONB,
    "discountNote" TEXT,
    "convertedClientId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Lead_convertedClientId_key" ON "Lead"("convertedClientId");
CREATE UNIQUE INDEX "Lead_source_externalId_key" ON "Lead"("source", "externalId");
CREATE INDEX "Lead_stage_idx" ON "Lead"("stage");
CREATE INDEX "Lead_phoneKey_idx" ON "Lead"("phoneKey");
CREATE INDEX "Lead_email_idx" ON "Lead"("email");
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "ReferralPartner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "LeadEvent" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT,
    "fromStage" "LeadStage",
    "toStage" "LeadStage",
    "authorId" TEXT,
    "authorName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LeadEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "LeadEvent_leadId_createdAt_idx" ON "LeadEvent"("leadId", "createdAt");
ALTER TABLE "LeadEvent" ADD CONSTRAINT "LeadEvent_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
