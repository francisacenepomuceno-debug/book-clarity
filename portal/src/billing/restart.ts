import type Stripe from "stripe";
import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { refreshClientStatus } from "@/stripe/clientStatusSync";
import { onSubscriptionChanged } from "@/stripe/handlers/subscription";
import { ensureClientSubscription, subscriptionsOf } from "@/clients/subscriptions";
import { startOfDayIn } from "@/domain/commission";
import { dayInTz } from "@/lib/format";
import { idOf } from "@/stripe/lines";
import { formatUsd } from "@/lib/money";
import type { ActionResult } from "@/billing/discounts";

const TZ = () => process.env.BUSINESS_TZ ?? "America/New_York";
const MAX_DAYS_AHEAD = 90;
const FORBIDDEN = { ok: false as const, error: "Only the Super Admin and Owners can restart a subscription." };

export type RestartInput = {
  clientId: string;
  packageId: string;
  /** What the client pays per month, in cents (the package's price unless set by hand). */
  monthlyCents: number;
  /** First charge, as YYYY-MM-DD in the business timezone. Today means charge right away. */
  firstChargeOn: string;
};
export type RestartDone = { subscriptionId: string; firstChargeOn: string; monthlyCents: number };

/**
 * Starts a new subscription for a client whose earlier one was cancelled (e.g. by Stripe after a failed payment).
 * Uses the customer's saved autopay method, bills nothing until the chosen date, and records the subscription so the
 * client is active again on it. A package the client already pays for can't be started twice.
 */
export async function restartClientNow(i: RestartInput, actorId: string | null, stripe: Stripe = getStripe()): Promise<ActionResult<RestartDone>> {
  const client = await db.client.findUnique({ where: { id: i.clientId } });
  if (!client) return { ok: false, error: "Client not found." };
  if (client.type === "ACE") return { ok: false, error: "ACE clients continue through the ACE decision, not from here." };
  if (!client.stripeCustomerId) return { ok: false, error: "This client has no Stripe customer yet." };
  const subs = await subscriptionsOf(client);
  if (!subs.some((s) => s.endedAt)) return { ok: false, error: "This client has no cancelled subscription to restart." };

  const pkg = await db.package.findUnique({ where: { id: i.packageId } });
  if (!pkg || !pkg.active) return { ok: false, error: "Choose a package." };
  if (!pkg.stripePriceId) return { ok: false, error: `${pkg.name} has no Stripe price. Set it on the Packages page first.` };
  if (subs.some((s) => !s.endedAt && s.packageId === pkg.id)) return { ok: false, error: `This client already pays for ${pkg.name}.` };
  if (!Number.isInteger(i.monthlyCents) || i.monthlyCents < 100 || i.monthlyCents > 10_000_000) return { ok: false, error: "Enter the monthly amount." };

  const today = dayInTz(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.firstChargeOn) || Number.isNaN(Date.parse(i.firstChargeOn))) return { ok: false, error: "Choose the first charge date." };
  if (i.firstChargeOn < today) return { ok: false, error: "The first charge date can't be in the past." };
  const latest = dayInTz(new Date(Date.now() + MAX_DAYS_AHEAD * 86400_000));
  if (i.firstChargeOn > latest) return { ok: false, error: `The first charge date can be at most ${MAX_DAYS_AHEAD} days away.` };
  const chargeNow = i.firstChargeOn === today;

  try {
    const cus = (await stripe.customers.retrieve(client.stripeCustomerId)) as Stripe.Customer | Stripe.DeletedCustomer;
    if (cus.deleted) return { ok: false, error: "This Stripe customer was deleted." };
    const pm = idOf(cus.invoice_settings?.default_payment_method as string | Stripe.PaymentMethod | null);
    if (!pm) return { ok: false, error: "This customer has no saved payment method in Stripe. Get one saved first (for example through a payment reminder link), then restart." };

    let item: Stripe.SubscriptionCreateParams.Item = { price: pkg.stripePriceId };
    if (pkg.isCustom || i.monthlyCents !== pkg.monthlyPriceCents) {
      const price = await stripe.prices.retrieve(pkg.stripePriceId);
      item = { price_data: { currency: "usd", product: idOf(price.product as string)!, unit_amount: i.monthlyCents, recurring: { interval: "month" } } };
    }
    // Noon on the chosen day in the business timezone, so the date reads the same for everyone.
    const trialEnd = Math.floor((startOfDayIn(i.firstChargeOn, TZ()).getTime() + 12 * 3600_000) / 1000);
    const sub = await stripe.subscriptions.create(
      {
        customer: client.stripeCustomerId,
        items: [item],
        default_payment_method: pm,
        ...(chargeNow ? {} : { trial_end: trialEnd }),
        proration_behavior: "none",
        payment_settings: { payment_method_types: ["card", "us_bank_account"] },
        metadata: { portalClientId: client.id, bc_restart: "1" },
      },
      { idempotencyKey: `bc-restart-${client.id}-${pkg.id}-${i.firstChargeOn}-${i.monthlyCents}` },
    );
    await ensureClientSubscription(client.id, sub.id, pkg.id, pkg.name);
    await onSubscriptionChanged(sub, false);
    await db.client.update({ where: { id: client.id }, data: { packageId: pkg.id } });
    await refreshClientStatus(client.id);
    await writeAudit({ actorId, action: "subscription_restarted", entity: "Client", entityId: client.id, after: { subscriptionId: sub.id, package: pkg.name, monthly: formatUsd(i.monthlyCents), firstChargeOn: i.firstChargeOn } });
    return { ok: true, subscriptionId: sub.id, firstChargeOn: i.firstChargeOn, monthlyCents: i.monthlyCents };
  } catch (e) {
    return { ok: false, error: `Stripe couldn't start the subscription: ${(e as Error).message}` };
  }
}

export async function restartClient(i: RestartInput): Promise<ActionResult<RestartDone>> {
  try {
    const actor = await requirePermission("clients.cancel");
    return await restartClientNow(i, actor.id);
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
}
