-- Payment receipts (emailed, and filed as PDFs in Google Drive).
ALTER TABLE "Client" ADD COLUMN "driveFolderId" TEXT;

CREATE TABLE "Receipt" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "paidOn" TIMESTAMP(3) NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "paidWith" TEXT NOT NULL,
    "invoiceNumber" TEXT,
    "hostedInvoiceUrl" TEXT,
    "description" TEXT NOT NULL,
    "periodLabel" TEXT,
    "lines" JSONB NOT NULL,
    "nextChargeOn" TIMESTAMP(3),
    "nextChargeCents" INTEGER,
    "nextIsFirstBill" BOOLEAN NOT NULL DEFAULT false,
    "driveFileId" TEXT,
    "driveUploadedAt" TIMESTAMP(3),
    "driveError" TEXT,
    "driveAttempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Receipt_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Receipt_invoiceId_key" ON "Receipt"("invoiceId");
CREATE INDEX "Receipt_clientId_idx" ON "Receipt"("clientId");
CREATE INDEX "Receipt_driveUploadedAt_idx" ON "Receipt"("driveUploadedAt");
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
