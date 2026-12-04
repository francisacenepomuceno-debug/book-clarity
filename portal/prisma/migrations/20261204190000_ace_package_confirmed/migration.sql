ALTER TABLE "Client" ADD COLUMN "continuationPackageConfirmedAt" TIMESTAMP(3);
ALTER TABLE "Client" ADD COLUMN "continuationPackageConfirmedById" TEXT;

-- Clients who already signed under the earlier flow are not sent back to wait for a confirmation.
UPDATE "Client" SET "continuationPackageConfirmedAt" = NOW()
WHERE "id" IN (SELECT "clientId" FROM "ContinuationAgreement" WHERE "voidedAt" IS NULL);
