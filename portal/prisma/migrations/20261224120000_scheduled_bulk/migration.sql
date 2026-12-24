-- CreateTable
CREATE TABLE "ScheduledBulk" (
    "id" TEXT NOT NULL,
    "batch" TEXT NOT NULL,
    "sendAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "rows" JSONB NOT NULL,
    "total" INTEGER NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "result" JSONB,

    CONSTRAINT "ScheduledBulk_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ScheduledBulk_batch_key" ON "ScheduledBulk"("batch");

-- CreateIndex
CREATE INDEX "ScheduledBulk_status_sendAt_idx" ON "ScheduledBulk"("status", "sendAt");
