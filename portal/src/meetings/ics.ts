/** One calendar file (.ics) holding every meeting of a series, so the client adds them all in a single step. */
export type IcsMeeting = { uid: string; start: Date; minutes: number; location: string | null };

const pad = (n: number) => String(n).padStart(2, "0");
const utc = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Lines longer than 75 bytes are folded (RFC 5545). */
function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = ch;
    } else cur += ch;
  }
  out.push(cur);
  return out.join("\r\n ");
}

export function buildSeriesIcs(opts: { title: string; description: string; meetings: IcsMeeting[]; now?: Date }): string {
  const stamp = utc(opts.now ?? new Date());
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Book Clarity//Meetings//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${esc(opts.title)}`, "REFRESH-INTERVAL;VALUE=DURATION:PT12H", "X-PUBLISHED-TTL:PT12H"];
  for (const m of opts.meetings) {
    const desc = [opts.description, m.location ? `Join on Zoom: ${m.location}` : ""].filter(Boolean).join("\n");
    lines.push(
      "BEGIN:VEVENT",
      `UID:${m.uid}`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${utc(m.start)}`,
      `DTEND:${utc(new Date(m.start.getTime() + m.minutes * 60_000))}`,
      `SUMMARY:${esc(opts.title)}`,
      `DESCRIPTION:${esc(desc)}`,
      ...(m.location ? [`LOCATION:${esc(m.location)}`, `URL:${m.location}`] : []),
      "STATUS:CONFIRMED",
      "BEGIN:VALARM",
      "TRIGGER:-PT15M",
      "ACTION:DISPLAY",
      `DESCRIPTION:${esc(opts.title)}`,
      "END:VALARM",
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
