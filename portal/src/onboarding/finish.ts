import { db } from "@/lib/db";
import { nextStep } from "@/domain/onboarding";
import { refreshClientStatus } from "@/stripe/clientStatusSync";

/**
 * Finishes the onboarding once every step is done: the call booked AND confirmed as held, and the QuickBooks invite
 * accepted (or skipped). Safe to call any time; does nothing until then. Returns true when it just finished.
 */
export async function completeIfReady(onboardingId: string, now: Date = new Date()): Promise<boolean> {
  const o = await db.onboarding.findUnique({ where: { id: onboardingId }, include: { client: true } });
  if (!o || o.completedAt) return false;
  if (nextStep(o, o.client.type) !== "done") return false;
  const r = await db.onboarding.updateMany({ where: { id: o.id, completedAt: null }, data: { completedAt: now, lastProgressAt: now } });
  if (r.count === 1) await refreshClientStatus(o.clientId, now);
  return r.count === 1;
}
