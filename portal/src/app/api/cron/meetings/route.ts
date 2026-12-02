import { syncMeetingSeries } from "@/meetings/series";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Every 5 minutes: books the repeating meetings for clients who just booked on the monthly or quarterly calendar. */
export async function GET(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    return Response.json(await syncMeetingSeries());
  } catch (e) {
    console.error("[meetings-cron] failed:", (e as Error).message);
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}
