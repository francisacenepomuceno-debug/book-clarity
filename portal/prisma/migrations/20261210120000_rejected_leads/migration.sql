-- CreateTable
CREATE TABLE "RejectedLead" (
    "id" TEXT NOT NULL,
    "externalId" TEXT,
    "companyName" TEXT,
    "contactName" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "website" TEXT,
    "state" TEXT,
    "trade" TEXT,
    "estimatedRevenueCents" INTEGER,
    "sourceTag" TEXT,
    "reason" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RejectedLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RejectedLeadNote" (
    "id" TEXT NOT NULL,
    "rejectedId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "authorId" TEXT,
    "authorName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RejectedLeadNote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RejectedLead_createdAt_idx" ON "RejectedLead"("createdAt");

-- CreateIndex
CREATE INDEX "RejectedLead_externalId_idx" ON "RejectedLead"("externalId");

-- CreateIndex
CREATE INDEX "RejectedLeadNote_rejectedId_createdAt_idx" ON "RejectedLeadNote"("rejectedId", "createdAt");

-- AddForeignKey
ALTER TABLE "RejectedLeadNote" ADD CONSTRAINT "RejectedLeadNote_rejectedId_fkey" FOREIGN KEY ("rejectedId") REFERENCES "RejectedLead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
