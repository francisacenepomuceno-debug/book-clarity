import { db } from "@/lib/db";

/** How far back a rejected-token failure still counts. */
const WINDOW_DAYS = 7;

export type GhlProblem = { since: Date; failed: number };

/**
 * Is GHL refusing the portal's token (401 "Invalid Private Integration token")? Read from the message log, so there is
 * no extra check against GHL: the problem is reported when a message failed with a 401 in the last 7 days and nothing
 * has been sent successfully since that failure. It clears itself as soon as one message goes out.
 */
export async function ghlTokenProblem(now: Date = new Date()): Promise<GhlProblem | null> {
  const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
  const bad = { status: "FAILED", createdAt: { gte: since }, error: { contains: "(401)" } };
  const latest = await db.notification.findFirst({ where: bad, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (!latest) return null;
  const sentAfter = await db.notification.count({ where: { status: "SENT", sentAt: { gt: latest.createdAt } } });
  if (sentAfter > 0) return null;
  const first = await db.notification.findFirst({ where: bad, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
  return { since: first!.createdAt, failed: await db.notification.count({ where: bad }) };
}
