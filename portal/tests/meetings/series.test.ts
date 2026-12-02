import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { firstSlotWithin, recurringSlot, syncMeetingSeries } from "@/meetings/series";
import { resetDb } from "../helpers/db";

const TZ = "America/New_York";

describe("recurringSlot", () => {
  it("keeps the same weekday-of-the-month and local time, across a daylight-saving change", () => {
    // 2nd Tuesday of Nov 2026 (Nov 10), 10:00 New York = 15:00Z (EST).
    const first = new Date("2026-11-10T15:00:00Z");
    const dec = recurringSlot(first, 1, TZ);
    expect(dec.target.toISOString()).toBe("2026-12-08T15:00:00.000Z"); // 2nd Tuesday of Dec
    const mar = recurringSlot(first, 4, TZ); // 2nd Tuesday of Mar 2027 = Mar 9, still EST
    expect(mar.target.toISOString()).toBe("2027-03-09T15:00:00.000Z");
    expect(mar.periodEnd.toISOString()).toBe("2027-04-01T03:59:59.999Z"); // end of March, New York (EDT by then)
    const apr = recurringSlot(first, 5, TZ); // Apr 13, EDT: 10:00 local is 14:00Z
    expect(apr.target.toISOString()).toBe("2027-04-13T14:00:00.000Z");
  });
  it("uses the last matching weekday when the month has no 5th one", () => {
    const fifthFriday = new Date("2026-10-30T14:00:00Z"); // 5th Friday of Oct 2026
    expect(recurringSlot(fifthFriday, 1, TZ).target.toISOString()).toBe("2026-11-27T15:00:00.000Z"); // last Friday of Nov, EST
  });
});

describe("firstSlotWithin", () => {
  it("takes the earliest slot at or after the target and not after the month's end", () => {
    const slots = ["2026-12-08T10:00:00-05:00", "2026-12-09T09:00:00-05:00", "2026-12-31T16:00:00-05:00"];
    expect(firstSlotWithin(slots, new Date("2026-12-08T15:30:00Z"), new Date("2027-01-01T04:59:00Z"))).toBe("2026-12-09T09:00:00-05:00");
    expect(firstSlotWithin(slots, new Date("2026-12-31T22:00:00Z"), new Date("2027-01-01T04:59:00Z"))).toBeNull();
  });
});

describe("syncMeetingSeries", () => {
  const NOW = new Date("2026-12-02T12:00:00Z");
  type Ev = { id: string; contactId: string; startTime: string; appointmentStatus: string; address?: string };
  const first: Ev = { id: "evt_first", contactId: "c1", startTime: "2026-12-08T10:00:00-05:00", appointmentStatus: "confirmed", address: "https://zoom.example/j/first" };
  let events: Ev[];
  const slots = vi.fn();
  const create = vi.fn();
  const send = vi.fn(async (_i: { contactId: string; type: "Email" | "SMS"; subject?: string; html?: string; message?: string }) => "m1");
  const MONTHLY = "Fy4Z1nfdADxyF2g7Brng";
  const deps = () => ({ events: async (cal: string) => (cal === MONTHLY ? events : []), slots, create, send });

  beforeEach(async () => {
    await resetDb();
    process.env.GHL_API_TOKEN = "t";
    process.env.GHL_LOCATION_ID = "l";
    process.env.PORTAL_BASE_URL = "https://portal.example";
    events = [first];
    slots.mockReset();
    create.mockReset();
    send.mockClear();
    let n = 0;
    create.mockImplementation(async () => ({ id: `evt_${++n}`, address: `https://zoom.example/j/${n}` }));
    // Every target slot is free except the Feb 9 one (busy → the next day).
    slots.mockImplementation(async (_cal: string, from: Date) => {
      const iso = from.toISOString().slice(0, 10) === "2027-02-09" ? "2027-02-10T10:00:00-05:00" : from.toISOString();
      return [iso];
    });
  });

  it("plans a monthly series (12 in all), books each on the recurring slot or the next free one, and emails the client once", async () => {
    const r = await syncMeetingSeries({ now: NOW }, deps());
    expect(r).toMatchObject({ newSeries: 1, booked: 11, missed: 0, failed: 0 }); // 12 in all, the client's own first one included
    const items = await db.meetingSeriesItem.findMany({ orderBy: { sequence: "asc" } });
    expect(items.every((i) => i.status === "booked")).toBe(true);
    expect(items[0].bookedStart?.toISOString()).toBe("2027-01-12T15:00:00.000Z"); // 2nd Tuesday of January, same time
    expect(items[1].bookedStart?.toISOString()).toBe("2027-02-10T15:00:00.000Z"); // Feb 9 was busy: next free slot, still in February
    expect(send).toHaveBeenCalledTimes(1);
    const sent = { html: send.mock.calls[0][0].html ?? "" };
    const series = await db.meetingSeries.findFirstOrThrow();
    expect(sent.html).toContain("https://zoom.example/j/first");
    expect(sent.html).toContain(`/api/meetings/calendar/${series.icsToken}`);
    expect(sent.html).toContain("Add all 12 meetings to your calendar with one click");
    expect(sent.html).toContain("webcal://portal.example/api/meetings/calendar/");
    expect(sent.html).toContain("https://calendar.google.com/calendar/r?cid=");
    expect(sent.html).toContain("https://outlook.live.com/calendar/0/addfromweb?url=");
    expect((sent.html.match(/<li><strong>/g) ?? []).length).toBe(12);
    expect((await db.meetingSeriesItem.findFirstOrThrow({ where: { sequence: 1 } })).address).toMatch(/^https:\/\/zoom\.example\/j\//);
    // Nothing is booked twice on a later run, and no second email goes out.
    events = [first, ...create.mock.results.map((_, i) => ({ id: `evt_${i + 1}`, contactId: "c1", startTime: "2027-01-01T10:00:00-05:00", appointmentStatus: "confirmed" }))];
    const again = await syncMeetingSeries({ now: NOW }, deps());
    expect(again).toMatchObject({ newSeries: 0, booked: 0 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("retries a meeting with no free slot, then marks it missed once its month is over", async () => {
    slots.mockResolvedValue([]);
    const a = await syncMeetingSeries({ now: NOW }, deps());
    expect(a.booked).toBe(0);
    expect(a.stillPending).toBeGreaterThan(0);
    expect(send).not.toHaveBeenCalled();
    const b = await syncMeetingSeries({ now: new Date("2027-02-05T12:00:00Z") }, deps()); // January is over
    expect(b.missed).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });

  it("skips a meeting another run is booking right now, and picks it up again once that claim is stale", async () => {
    await syncMeetingSeries({ now: NOW }, deps());
    await db.meetingSeriesItem.updateMany({ where: { sequence: 3 }, data: { status: "pending", eventId: null, bookedStart: null, claimedAt: new Date(NOW.getTime() - 60_000) } });
    create.mockClear();
    const a = await syncMeetingSeries({ now: NOW }, deps());
    expect(create).not.toHaveBeenCalled();
    expect(a.stillPending).toBe(1);
    const b = await syncMeetingSeries({ now: new Date(NOW.getTime() + 10 * 60_000) }, deps());
    expect(create).toHaveBeenCalledTimes(1);
    expect(b.booked).toBe(1);
  });

  it("books the series but sends no dates email while client notices are off, and never sends it later", async () => {
    await db.setting.update({ where: { key: "launch" }, data: { value: { noticesOn: false, checks: {} } } });
    const r = await syncMeetingSeries({ now: NOW }, deps());
    expect(r.booked).toBe(11);
    expect(send).not.toHaveBeenCalled();
    await db.setting.update({ where: { key: "launch" }, data: { value: { noticesOn: true, checks: {} } } });
    await syncMeetingSeries({ now: new Date(NOW.getTime() + 600_000) }, deps());
    expect(send).not.toHaveBeenCalled();
  });
});
