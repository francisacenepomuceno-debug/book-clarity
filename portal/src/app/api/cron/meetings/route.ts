import { hasBearer } from "@/lib/secrets";
import { syncMeetingSeries } from "@/meetings/series";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Every 15 minutes: books the repeating meetings for clients who just booked on the monthly or quarterly calendar. */
export async function GET(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!hasBearer(req, secret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const r = await syncMeetingSeries();
    // Quiet when there is nothing to do; otherwise say what happened, and why when the run was skipped.
    if (r.skipped) console.warn(`[meetings-cron] skipped: ${r.skipped}`);
    else if (r.newSeries || r.booked || r.missed || r.failed) console.log(`[meetings-cron] ${JSON.stringify(r)}`);
    return Response.json(r);
  } catch (e) {
    console.error("[meetings-cron] failed:", (e as Error).message);
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}
