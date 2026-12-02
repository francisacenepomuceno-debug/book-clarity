import { describe, expect, it } from "vitest";
import { buildSeriesIcs } from "@/meetings/ics";

describe("buildSeriesIcs", () => {
  it("puts every meeting in one calendar file with UTC times, the Zoom link and a reminder", () => {
    const ics = buildSeriesIcs({
      title: "Book Clarity monthly strategy session",
      description: "Your meeting with Jose and Alex; bring questions, notes.",
      now: new Date("2026-12-02T12:00:00Z"),
      meetings: [
        { uid: "a@bc", start: new Date("2026-12-09T21:00:00Z"), minutes: 60, location: "https://us06web.zoom.us/j/1?pwd=x" },
        { uid: "b@bc", start: new Date("2027-01-13T21:00:00Z"), minutes: 60, location: null },
      ],
    });
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect((ics.match(/BEGIN:VEVENT/g) ?? []).length).toBe(2);
    expect(ics).toContain("DTSTART:20261209T210000Z");
    expect(ics).toContain("DTEND:20261209T220000Z");
    expect(ics).toContain("LOCATION:https://us06web.zoom.us/j/1?pwd=x");
    expect(ics).toContain("TRIGGER:-PT15M");
    // Commas and semicolons in text are escaped, and no line runs past 75 bytes.
    expect(ics).toContain("bring questions\\, notes");
    expect(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
  });
});
