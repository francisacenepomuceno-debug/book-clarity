import { hasBearer } from "@/lib/secrets";
import { runDaily } from "@/notify/daily";
import { encryptExistingTotpSecrets } from "@/users/totpEncrypt";
import { recordCronRun, runCronHealth } from "@/health/cron";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Daily job (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). */
export async function GET(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!hasBearer(req, secret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  // Keys saved before TOTP_ENCRYPTION_KEY was set get encrypted here. A problem never stops the daily job.
  await encryptExistingTotpSecrets().catch((e) => console.error("[daily] encrypting authenticator keys:", (e as Error).message));
  const result = await recordCronRun("daily", () => runDaily());
  // After the work, so a problem with the other jobs is noticed at least daily even if the 15-minute job is the one that died.
  await runCronHealth();
  return Response.json(result);
}
