-- The month of service an invoice pays for (null for onboarding fees and one-off invoices).
ALTER TABLE "Invoice" ADD COLUMN "servicePeriodStart" TIMESTAMP(3),
ADD COLUMN "servicePeriodEnd" TIMESTAMP(3);
