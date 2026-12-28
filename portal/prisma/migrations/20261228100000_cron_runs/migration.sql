-- CreateTable
CREATE TABLE "CronRun" (
    "job" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastStartedAt" TIMESTAMP(3),
    "lastFinishedAt" TIMESTAMP(3),
    "lastOkAt" TIMESTAMP(3),
    "lastStatus" TEXT,
    "lastError" TEXT,
    "failedSteps" TEXT,
    "failStreak" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CronRun_pkey" PRIMARY KEY ("job")
);
