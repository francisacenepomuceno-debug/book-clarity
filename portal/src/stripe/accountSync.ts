import type Stripe from "stripe";
import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { getPaymentMethodFunding } from "@/stripe/deps";
import { onSubscriptionChanged } from "@/stripe/handlers/subscription";
import { onCustomerUpdated } from "@/stripe/handlers/customer";

export type AccountSyncResult = { subscriptions: { checked: number; updated: number; failed: number }; customers: { checked: number; failed: number } };

const endedAtOf = (s: Stripe.Subscription) => s.status === "canceled" || s.status === "incomplete_expired";

/**
 * Safety net for subscription and customer events that never arrived: every Stripe subscription is compared with the
 * portal's record (status, ended or not) and the same code a live event would run is applied wherever they differ;
 * every customer the portal knows has its payment-method type and billing state re-read. Read-only against Stripe.
 */
export async function syncSubscriptionsAndCustomers(stripe?: Stripe): Promise<AccountSyncResult> {
  const api = stripe ?? getStripe();
  const result: AccountSyncResult = { subscriptions: { checked: 0, updated: 0, failed: 0 }, customers: { checked: 0, failed: 0 } };

  const known = new Map((await db.clientSubscription.findMany({ select: { stripeSubscriptionId: true, status: true, endedAt: true } })).map((r) => [r.stripeSubscriptionId, r]));
  const mainOf = new Map((await db.client.findMany({ where: { stripeSubscriptionId: { not: null } }, select: { stripeSubscriptionId: true, subscriptionStatus: true } })).map((c) => [c.stripeSubscriptionId as string, c.subscriptionStatus]));
  try {
    for await (const sub of api.subscriptions.list({ status: "all", limit: 100 })) {
      result.subscriptions.checked++;
      const row = known.get(sub.id);
      const ended = endedAtOf(sub);
      const inSync = row ? row.status === sub.status && (row.endedAt !== null) === ended && (!mainOf.has(sub.id) || mainOf.get(sub.id) === sub.status) : false;
      if (inSync) continue;
      // Old cancelled subscriptions the portal never recorded stay unrecorded (they would only add history rows).
      if (!row && ended) continue;
      // A subscription the portal has never recorded is only picked up when it belongs to a known client (the handler checks).
      try {
        await onSubscriptionChanged(sub, false);
        result.subscriptions.updated++;
      } catch (e) {
        result.subscriptions.failed++;
        console.error(`[account-sync] subscription ${sub.id}:`, (e as Error).message);
      }
    }
  } catch (e) {
    result.subscriptions.failed++;
    console.error("[account-sync] listing subscriptions:", (e as Error).message);
  }

  const ids = (await db.client.findMany({ where: { stripeCustomerId: { not: null } }, select: { stripeCustomerId: true }, distinct: ["stripeCustomerId"] })).map((c) => c.stripeCustomerId as string);
  for (const id of ids) {
    result.customers.checked++;
    try {
      const cus = await api.customers.retrieve(id);
      if (cus.deleted) continue;
      await onCustomerUpdated(cus, (pm) => getPaymentMethodFunding(pm, api));
    } catch (e) {
      result.customers.failed++;
      console.error(`[account-sync] customer ${id}:`, (e as Error).message);
    }
  }
  return result;
}
