import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { GET } from "@/app/api/meetings/calendar/[token]/route";
import { resetDb } from "../helpers/db";

beforeEach(async () => { await resetDb(); });

const call = (token: string) => GET(new Request("https://portal.example/x"), { params: Promise.resolve({ token }) });

describe("calendar feed", () => {
  it("serves every booked meeting as one calendar the browser shows rather than downloads, with or without .ics on the key", async () => {
    const s = await db.meetingSeries.create({
      data: {
        calendarId: "Fy4Z1nfdADxyF2g7Brng", contactId: "c1", firstEventId: "e0", firstStartsAt: new Date("2026-12-10T21:00:00Z"), firstAddress: "https://zoom.example/j/0", everyMonths: 1, total: 3,
        items: { create: [
          { sequence: 1, targetStart: new Date("2027-01-14T21:00:00Z"), periodEnd: new Date("2027-01-31T23:00:00Z"), status: "booked", bookedStart: new Date("2027-01-15T21:00:00Z"), address: "https://zoom.example/j/1" },
          { sequence: 2, targetStart: new Date("2027-02-11T21:00:00Z"), periodEnd: new Date("2027-02-28T23:00:00Z"), status: "missed" },
        ] },
      },
    });
    for (const key of [s.icsToken, `${s.icsToken}.ics`]) {
      const r = await call(key);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain("text/calendar");
      expect(r.headers.get("content-disposition")).toContain("inline");
      const body = await r.text();
      expect((body.match(/BEGIN:VEVENT/g) ?? []).length).toBe(2); // the first meeting and the booked one; the missed one is left out
      expect(body).toContain("DTSTART:20261210T210000Z");
      expect(body).toContain("DTSTART:20270115T210000Z");
      expect(body).toContain("https://zoom.example/j/1");
    }
    expect((await call("nope")).status).toBe(404);
  });
});
