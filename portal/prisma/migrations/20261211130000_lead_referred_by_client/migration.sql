-- AlterTable
ALTER TABLE "Lead" ADD COLUMN "referredByClientId" TEXT;

-- CreateIndex
CREATE INDEX "Lead_referredByClientId_idx" ON "Lead"("referredByClientId");

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_referredByClientId_fkey" FOREIGN KEY ("referredByClientId") REFERENCES "Client"("id") ON DELETE SET NULL ON UPDATE CASCADE;
