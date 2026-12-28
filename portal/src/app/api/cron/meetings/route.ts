import { hasBearer } from "@/lib/secrets";
import { syncMeetingSeries } from "@/meetings/series";
import { syncOnboardingCalls } from "@/onboarding/callSync";
import { runCallReminders } from "@/onboarding/callReminders";
import { runDueBulk } from "@/notify/scheduled";
import { recordCronRun, runCronHealth } from "@/health/cron";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Every 15 minutes: books the repeating meetings for clients who just booked on the monthly or quarterly calendar, and handles onboarding calls (new bookings, call reminders). */
export async function GET(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!hasBearer(req, secret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const r = await recordCronRun("meetings", () => syncMeetingSeries(), () => []);
    // Same tick (the database is awake anyway): new onboarding-call bookings are picked up within 15 minutes, then
    // the clients whose call is coming up get their reminders. A failure here never stops the meeting job.
    const onboarding = await syncOnboardingCalls().catch((e) => { console.warn("[meetings-cron] onboarding calls:", (e as Error).message); return null; });
    const callReminders = await runCallReminders().catch((e) => { console.warn("[meetings-cron] call reminders:", (e as Error).message); return 0; });
    if (callReminders || onboarding?.recorded) console.log(`[meetings-cron] onboarding calls ${JSON.stringify({ recorded: onboarding?.recorded, reminders: callReminders })}`);
    // Scheduled "Send a message to clients" batches whose time has come. A failure here never stops the meeting job.
    const bulk = await runDueBulk({ budgetMs: 80_000 }).catch((e) => { console.warn("[meetings-cron] scheduled messages:", (e as Error).message); return 0; });
    if (bulk) console.log(`[meetings-cron] scheduled message batches finished: ${bulk}`);
    // Quiet when there is nothing to do; otherwise say what happened, and why when the run was skipped.
    if (r.skipped) console.warn(`[meetings-cron] skipped: ${r.skipped}`);
    else if (r.newSeries || r.booked || r.missed || r.failed) console.log(`[meetings-cron] ${JSON.stringify(r)}`);
    // The jobs are watched from here every 15 minutes (the daily and webhook jobs also run the check).
    await runCronHealth();
    return Response.json(r);
  } catch (e) {
    console.error("[meetings-cron] failed:", (e as Error).message);
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}
