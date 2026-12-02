CREATE TABLE "MeetingSeries" (
    "id" TEXT NOT NULL,
    "calendarId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "firstEventId" TEXT NOT NULL,
    "firstStartsAt" TIMESTAMP(3) NOT NULL,
    "everyMonths" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "summarySentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MeetingSeries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MeetingSeries_firstEventId_key" ON "MeetingSeries"("firstEventId");
CREATE INDEX "MeetingSeries_calendarId_contactId_idx" ON "MeetingSeries"("calendarId", "contactId");

CREATE TABLE "MeetingSeriesItem" (
    "id" TEXT NOT NULL,
    "seriesId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "targetStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "eventId" TEXT,
    "bookedStart" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    CONSTRAINT "MeetingSeriesItem_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MeetingSeriesItem_seriesId_sequence_key" ON "MeetingSeriesItem"("seriesId", "sequence");
ALTER TABLE "MeetingSeriesItem" ADD CONSTRAINT "MeetingSeriesItem_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "MeetingSeries"("id") ON DELETE CASCADE ON UPDATE CASCADE;
