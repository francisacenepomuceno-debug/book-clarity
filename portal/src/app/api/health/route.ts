import { db } from "@/lib/db";
import { checkCronHealth } from "@/health/cron";

export const dynamic = "force-dynamic";

/**
 * For an outside uptime monitor (UptimeRobot, Better Stack, ...): 200 when the site and database answer and every
 * scheduled job has finished a run recently, 503 otherwise. Public on purpose, so a monitor can reach it; it shows only
 * job names and ages, never client or payment details, and sends nothing itself.
 */
export async function GET(): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  try {
    await db.$queryRaw`SELECT 1`;
  } catch {
    return Response.json({ ok: false, problems: ["The database is not answering."] }, { status: 503, headers });
  }
  try {
    const h = await checkCronHealth();
    return Response.json(
      { ok: h.ok, problems: h.problems.map((p) => p.text), jobs: h.jobs.map((j) => ({ job: j.job, ok: j.ok, minutesSinceLastRun: j.minutesSinceFinish, failedSteps: j.degraded })) },
      { status: h.ok ? 200 : 503, headers },
    );
  } catch {
    return Response.json({ ok: false, problems: ["The job check could not run."] }, { status: 503, headers });
  }
}
