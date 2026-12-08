-- AlterTable
ALTER TABLE "Client" ADD COLUMN "importedIntake" JSONB,
ADD COLUMN "importedIntakeAt" TIMESTAMP(3);
