-- CreateEnum
CREATE TYPE "ExecutiveKind" AS ENUM ('PARTNER', 'AFFILIATE');

-- CreateEnum
CREATE TYPE "W9Status" AS ENUM ('NOT_REQUESTED', 'REQUESTED', 'RECEIVED');

-- AlterTable
ALTER TABLE "Executive" ADD COLUMN "kind" "ExecutiveKind" NOT NULL DEFAULT 'PARTNER',
ADD COLUMN "w9Status" "W9Status" NOT NULL DEFAULT 'NOT_REQUESTED',
ADD COLUMN "w9At" TIMESTAMP(3);

-- Joe Harrell is an affiliate (10% for 12 months, direct clients only).
UPDATE "Executive" SET "kind" = 'AFFILIATE' WHERE "name" ILIKE 'joe harrell%';
