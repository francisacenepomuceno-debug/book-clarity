ALTER TABLE "ClientSubscription" ADD COLUMN "cancelAt" TIMESTAMP(3);
ALTER TABLE "ClientSubscription" ADD COLUMN "cancelReason" TEXT;
ALTER TABLE "ClientSubscription" ADD COLUMN "canceledById" TEXT;
