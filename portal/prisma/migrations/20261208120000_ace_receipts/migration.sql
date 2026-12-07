-- Receipts for ACE batch payments (no client or invoice row behind them).
ALTER TABLE "Receipt" ALTER COLUMN "invoiceId" DROP NOT NULL;
ALTER TABLE "Receipt" ALTER COLUMN "clientId" DROP NOT NULL;
ALTER TABLE "Receipt" ADD COLUMN "batchId" TEXT;
CREATE UNIQUE INDEX "Receipt_batchId_key" ON "Receipt"("batchId");
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "AceBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
