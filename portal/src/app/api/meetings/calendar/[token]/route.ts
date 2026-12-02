import { db } from "@/lib/db";
import { buildSeriesIcs } from "@/meetings/ics";
import { getMeetingSeriesSettings } from "@/meetings/series";

export const dynamic = "force-dynamic";

/**
 * The one calendar file for a client's repeating meetings (linked from their dates email). Public, but the address
 * contains a random key that only that email has.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }): Promise<Response> {
  // Links end in ".ics" (calendar apps expect that); the random key is the part before it.
  const token = (await ctx.params).token.replace(/\.ics$/i, "");
  const series = await db.meetingSeries.findUnique({ where: { icsToken: token }, include: { items: { where: { status: "booked" }, orderBy: { sequence: "asc" } } } });
  if (!series) return new Response("Not found", { status: 404 });
  const settings = await getMeetingSeriesSettings();
  const plan = settings.plans.find((p) => p.calendarId === series.calendarId);
  const minutes = plan?.durationMinutes ?? 60;
  const label = plan?.label ?? "recurring";
  const meetings = [
    { uid: `${series.id}-first@book-clarity`, start: series.firstStartsAt, minutes, location: series.firstAddress },
    ...series.items.filter((i) => i.bookedStart).map((i) => ({ uid: `${i.id}@book-clarity`, start: i.bookedStart as Date, minutes, location: i.address })),
  ];
  const ics = buildSeriesIcs({ title: `Book Clarity ${label} strategy session`, description: "Your meeting with Jose and Alex from Book Clarity.", meetings });
  return new Response(ics, { headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'inline; filename="book-clarity-meetings.ics"', "Cache-Control": "no-store" } });
}
