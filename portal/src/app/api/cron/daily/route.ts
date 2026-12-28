import { hasBearer } from "@/lib/secrets";
import { runDaily } from "@/notify/daily";
import { recordCronRun, runCronHealth } from "@/health/cron";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Daily job (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). */
export async function GET(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!hasBearer(req, secret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const result = await recordCronRun("daily", () => runDaily());
  // After the work, so a problem with the other jobs is noticed at least daily even if the 15-minute job is the one that died.
  await runCronHealth();
  return Response.json(result);
}
