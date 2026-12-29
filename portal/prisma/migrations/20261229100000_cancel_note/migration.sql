-- AlterTable
ALTER TABLE "ClientSubscription" ADD COLUMN "cancelRequestedAt" TIMESTAMP(3),
ADD COLUMN "cancelKind" TEXT;
