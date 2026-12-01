ALTER TYPE "CommissionKind" ADD VALUE 'MANUAL';
ALTER TABLE "CommissionEntry" ADD COLUMN "note" TEXT;
