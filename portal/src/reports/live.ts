import { db } from "@/lib/db";
import type { StoredClientStatus } from "@/domain/clientStatus";

/** Statuses that count as an active client right now: being served, whether paying, behind, or prepaid by ACE. */
export const ACTIVE_NOW: StoredClientStatus[] = ["CURRENT", "UNPAID", "PAST_DUE", "AT_RISK", "PREPAID_ACE", "CONTINUING_AWAITING_PM", "ACE_AWAITING_DECISION"];

export type LiveRow = { subscriptionId: string; packageMonthlyCents: number; hasDiscount: boolean };

/**
 * The month we are in, in real time: how many clients are active right now, and the monthly package money they pay
 * today (each live subscription's price, less any Stripe coupon taken from its latest bill). Paused, suspended, still
 * onboarding and ended clients are left out; ACE-prepaid clients count as active but add no MRR, like past months.
 */
export async function liveActiveAndMrr(rows: LiveRow[], now: Date = new Date()): Promise<{ active: number; mrrCents: number }> {
  const clients = await db.client.findMany({
    where: { status: { in: ACTIVE_NOW }, pausedAt: null, OR: [{ endedAt: null }, { endedAt: { gt: now } }] },
    select: { id: true },
  });
  const activeIds = new Set(clients.map((c) => c.id));
  const subs = await db.clientSubscription.findMany({ where: { stripeSubscriptionId: { in: rows.map((r) => r.subscriptionId) }, endedAt: null }, select: { stripeSubscriptionId: true, clientId: true } });
  const owner = new Map(subs.map((s) => [s.stripeSubscriptionId, s.clientId]));
  // A client's main subscription may only be recorded on the client itself.
  const mains = await db.client.findMany({ where: { stripeSubscriptionId: { in: rows.map((r) => r.subscriptionId) } }, select: { id: true, stripeSubscriptionId: true } });
  for (const m of mains) if (m.stripeSubscriptionId && !owner.has(m.stripeSubscriptionId)) owner.set(m.stripeSubscriptionId, m.id);

  const counted = rows.filter((r) => activeIds.has(owner.get(r.subscriptionId) ?? ""));
  const discounted = counted.filter((r) => r.hasDiscount).map((r) => r.subscriptionId);
  const couponBySub = new Map<string, number>();
  if (discounted.length) {
    const invoices = await db.invoice.findMany({
      where: { stripeSubscriptionId: { in: discounted }, kind: "SUBSCRIPTION", status: { notIn: ["void", "draft"] } },
      orderBy: { billedAt: "desc" },
      select: { stripeSubscriptionId: true, discountCents: true },
    });
    for (const i of invoices) if (i.stripeSubscriptionId && !couponBySub.has(i.stripeSubscriptionId)) couponBySub.set(i.stripeSubscriptionId, i.discountCents);
  }
  const mrrCents = counted.reduce((n, r) => n + Math.max(0, r.packageMonthlyCents - (couponBySub.get(r.subscriptionId) ?? 0)), 0);
  return { active: activeIds.size, mrrCents };
}
