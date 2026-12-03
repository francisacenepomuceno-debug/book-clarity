import type Stripe from "stripe";
import { subscriptionsOf } from "@/clients/subscriptions";
import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { refreshClientStatus } from "@/stripe/clientStatusSync";
import { onSubscriptionChanged } from "@/stripe/handlers/subscription";
import type { ActionResult } from "@/billing/discounts";

export const CANCEL_REASONS = ["Price", "Closing their business", "Switching to another provider", "Bringing it in-house", "Not satisfied with the service", "Non-payment", "Other"] as const;
export type CancelWhen = "period_end" | "now";
export type CancelInput = { clientId: string; /** A Stripe subscription id, or "all" for every package the client pays for. */ subscriptionId: string; when: CancelWhen; reason: string; note: string };
export type CancelDone = { canceled: number; scheduled: number; unpaidBills: number };

const FORBIDDEN = { ok: false as const, error: "Only the Super Admin and Owners can cancel a subscription." };

async function liveSubs(clientId: string) {
  const c = await db.client.findUniqueOrThrow({ where: { id: clientId } });
  return { c, live: (await subscriptionsOf(c)).filter((s) => !s.endedAt) };
}

/**
 * Cancels one package (or all of them) in Stripe. "period_end": the client keeps service and Stripe sends no more
 * bills after the month already paid. "now": Stripe ends it at once, with no refund or proration; bills that are
 * still unpaid stay open (they are counted so the staff member can void them in Stripe if they should not be collected).
 * The client ends in the portal when their last subscription does, exactly as for a cancellation made in Stripe.
 */
export async function cancelClientNow(i: CancelInput, actorId: string | null, stripe: Stripe = getStripe()): Promise<ActionResult<CancelDone>> {
  if (!(CANCEL_REASONS as readonly string[]).includes(i.reason)) return { ok: false, error: "Choose why they are cancelling." };
  const note = i.note.trim().slice(0, 300);
  const c0 = await db.client.findUnique({ where: { id: i.clientId } });
  if (!c0) return { ok: false, error: "Client not found." };
  if (c0.endedAt && c0.endedAt <= new Date()) return { ok: false, error: "This client has already ended." };
  const { c, live } = await liveSubs(i.clientId);
  if (!live.length) return { ok: false, error: c.type === "ACE" ? "This ACE client has no subscription to cancel. Use the ACE decision for what happens after the prepaid months." : "This client has no active Stripe subscription." };
  const targets = i.subscriptionId === "all" ? live : live.filter((s) => s.subscriptionId === i.subscriptionId);
  if (!targets.length) return { ok: false, error: "That subscription isn't active." };

  const stamp = Date.now() - (Date.now() % 60_000);
  const reasonText = note ? `${i.reason}: ${note}` : i.reason;
  const done: string[] = [];
  let canceled = 0, scheduled = 0;
  try {
    for (const t of targets) {
      let sub: Stripe.Subscription;
      if (i.when === "now") {
        sub = await stripe.subscriptions.cancel(t.subscriptionId, { prorate: false, invoice_now: false });
        canceled++;
      } else {
        sub = await stripe.subscriptions.update(t.subscriptionId, { cancel_at_period_end: true, metadata: { bc_cancel_reason: i.reason } }, { idempotencyKey: `bc-cancel-${t.subscriptionId}-${stamp}` });
        scheduled++;
      }
      done.push(t.subscriptionId);
      await onSubscriptionChanged(sub, i.when === "now");
      await db.clientSubscription.updateMany({ where: { stripeSubscriptionId: t.subscriptionId }, data: { cancelReason: reasonText, canceledById: actorId } });
    }
  } catch (e) {
    if (done.length) {
      await writeAudit({ actorId, action: i.when === "now" ? "subscription_canceled_now" : "subscription_cancel_scheduled", entity: "Client", entityId: i.clientId, after: { subscriptions: done, reason: i.reason, note, partial: true } });
      await refreshClientStatus(i.clientId);
    }
    return { ok: false, error: `Stripe couldn't cancel everything${done.length ? ` (${done.length} of ${targets.length} done)` : ""}: ${(e as Error).message}` };
  }
  await writeAudit({ actorId, action: i.when === "now" ? "subscription_canceled_now" : "subscription_cancel_scheduled", entity: "Client", entityId: i.clientId, after: { subscriptions: done, reason: i.reason, note } });
  await refreshClientStatus(i.clientId);
  const unpaidBills = i.when === "now" ? await db.invoice.count({ where: { stripeSubscriptionId: { in: done }, kind: "SUBSCRIPTION", status: "open" } }) : 0;
  return { ok: true, canceled, scheduled, unpaidBills };
}

/** Takes back a cancellation that is scheduled for the end of the paid period. */
export async function keepSubscriptionNow(clientId: string, subscriptionId: string, actorId: string | null, stripe: Stripe = getStripe()): Promise<ActionResult> {
  const row = await db.clientSubscription.findFirst({ where: { clientId, stripeSubscriptionId: subscriptionId } });
  if (!row?.cancelAt || row.endedAt) return { ok: false, error: "This subscription isn't scheduled to cancel." };
  try {
    const sub = await stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: false, metadata: { bc_cancel_reason: "" } });
    await onSubscriptionChanged(sub, false);
  } catch (e) {
    return { ok: false, error: `Stripe couldn't undo the cancellation: ${(e as Error).message}` };
  }
  await writeAudit({ actorId, action: "subscription_cancel_undone", entity: "Client", entityId: clientId, before: { subscription: subscriptionId, cancelAt: row.cancelAt, reason: row.cancelReason } });
  await refreshClientStatus(clientId);
  return { ok: true };
}

export async function cancelClient(i: CancelInput): Promise<ActionResult<CancelDone>> {
  try {
    const actor = await requirePermission("clients.cancel");
    return await cancelClientNow(i, actor.id);
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
}

export async function keepSubscription(clientId: string, subscriptionId: string): Promise<ActionResult> {
  try {
    const actor = await requirePermission("clients.cancel");
    return await keepSubscriptionNow(clientId, subscriptionId, actor.id);
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
}
