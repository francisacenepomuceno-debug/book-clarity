import type { ClientStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { deriveClientStatus } from "@/domain/clientStatus";

type StatusInvoice = { status: string; firstFailedAt: Date | null };

/**
 * The bill that decides a client's status. A client can pay for several packages (one subscription each), so the newest
 * bill of every live package is looked at and the worst one wins: a paid package never hides one that is unpaid or
 * failing. Bills of packages that have ended don't count while another package is live. One package: the newest bill.
 */
export async function invoiceDrivingStatus(clientId: string): Promise<StatusInvoice | null> {
  const newest = await db.invoice.findMany({
    where: { clientId, kind: "SUBSCRIPTION" },
    orderBy: [{ periodEnd: "desc" }, { id: "desc" }],
    distinct: ["stripeSubscriptionId"],
  });
  if (newest.length === 0) return null;
  const subs = await db.clientSubscription.findMany({ where: { clientId }, select: { stripeSubscriptionId: true, endedAt: true } });
  const ended = new Set(subs.filter((x) => x.endedAt).map((x) => x.stripeSubscriptionId));
  const live = subs.some((x) => !x.endedAt);
  const counted = live ? newest.filter((i) => !i.stripeSubscriptionId || !ended.has(i.stripeSubscriptionId)) : newest;
  const pool = counted.length ? counted : newest;
  const owed = pool.filter((i) => i.status === "open" || i.status === "uncollectible");
  if (owed.length === 0) return pool.reduce((a, b) => (b.periodEnd > a.periodEnd ? b : a));
  // Longest-failing first, then any unpaid one.
  return owed.sort((a, b) => (a.firstFailedAt?.getTime() ?? Infinity) - (b.firstFailedAt?.getTime() ?? Infinity))[0];
}

/** Recomputes and stores a client's status from what the portal knows. */
export async function refreshClientStatus(clientId: string, now: Date = new Date()): Promise<ClientStatus> {
  const c = await db.client.findUniqueOrThrow({ where: { id: clientId } });
  const latest = await invoiceDrivingStatus(clientId);
  // A client put in the pipeline by hand stays "Onboarding" until it's complete, whatever Stripe shows.
  const manual = await db.onboarding.findUnique({ where: { clientId }, select: { addedManually: true, completedAt: true } });
  const inManualPipeline = !!manual && manual.addedManually && !manual.completedAt;
  const status = deriveClientStatus({
    type: c.type,
    // An end date in the future (an ACE client who won't continue) takes effect when it arrives.
    endedAt: c.endedAt && c.endedAt <= now ? c.endedAt : null,
    paused: c.subscriptionStatus === "paused" || c.pausedAt !== null,
    suspended: c.suspendedAt !== null,
    // ACE clients are onboarded on their slot start date; others once they have a subscription (until Plan 4).
    onboardingComplete: !inManualPipeline && (c.stripeSubscriptionId !== null || c.aceSlotId !== null || c.status !== "ONBOARDING"),
    acePrepaidUntil: c.acePrepaidUntil,
    continuingAwaitingPm: c.continuationDecision === "CONTINUING" && c.stripeSubscriptionId === null,
    aceAwaitingDecision:
      c.type === "ACE" && c.acePrepaidUntil !== null && c.acePrepaidUntil <= now && c.stripeSubscriptionId === null && c.continuationDecision === null,
    latestInvoice: latest
      ? { status: latest.status as "open", firstFailedAt: latest.firstFailedAt }
      : null,
    now,
  });
  if (status !== c.status) await db.client.update({ where: { id: clientId }, data: { status } });
  return status;
}
