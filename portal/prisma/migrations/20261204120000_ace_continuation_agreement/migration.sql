ALTER TABLE "Client" ADD COLUMN "continuationPackageId" TEXT;
ALTER TABLE "Client" ADD COLUMN "continuationMonthlyCents" INTEGER;

CREATE TABLE "ContinuationAgreement" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "monthlyCents" INTEGER NOT NULL,
    "startsOn" TIMESTAMP(3) NOT NULL,
    "contractVersion" TEXT NOT NULL,
    "signedAt" TIMESTAMP(3) NOT NULL,
    "signerName" TEXT NOT NULL,
    "signerIp" TEXT,
    "signedText" TEXT NOT NULL,
    "signedHash" TEXT NOT NULL,
    "signatureImage" TEXT,
    "countersignedAt" TIMESTAMP(3),
    "countersignedById" TEXT,
    "countersignatureImage" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContinuationAgreement_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ContinuationAgreement_clientId_idx" ON "ContinuationAgreement"("clientId");
