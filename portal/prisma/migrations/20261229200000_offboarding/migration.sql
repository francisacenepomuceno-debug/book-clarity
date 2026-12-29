-- CreateTable
CREATE TABLE "Offboarding" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "refund" TEXT NOT NULL,
    "refundNote" TEXT,
    "lastServiceDate" TIMESTAMP(3),
    "lastCloseMonth" TEXT,
    "ownerUserId" TEXT,
    "checks" JSONB NOT NULL DEFAULT '{}',
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),

    CONSTRAINT "Offboarding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Offboarding_clientId_idx" ON "Offboarding"("clientId");

-- CreateIndex
CREATE INDEX "Offboarding_completedAt_idx" ON "Offboarding"("completedAt");

-- AddForeignKey
ALTER TABLE "Offboarding" ADD CONSTRAINT "Offboarding_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
