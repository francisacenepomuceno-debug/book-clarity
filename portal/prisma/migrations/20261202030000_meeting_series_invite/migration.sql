ALTER TABLE "MeetingSeries" ADD COLUMN "firstAddress" TEXT;
ALTER TABLE "MeetingSeries" ADD COLUMN "icsToken" TEXT NOT NULL DEFAULT gen_random_uuid()::text;
CREATE UNIQUE INDEX "MeetingSeries_icsToken_key" ON "MeetingSeries"("icsToken");
ALTER TABLE "MeetingSeriesItem" ADD COLUMN "address" TEXT;
