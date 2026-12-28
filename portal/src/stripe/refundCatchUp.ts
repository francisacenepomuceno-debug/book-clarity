import type Stripe from "stripe";
import { getStripe } from "@/stripe/client";
import { defaultWebhookDeps } from "@/stripe/deps";
import { onChargeRefunded } from "@/stripe/handlers/refund";
import type { WebhookDeps } from "@/stripe/webhook";

/** Stripe keeps events for 30 days, so that is as far back as a missed refund can be told apart from an old one. */
const LOOKBACK_DAYS = 30;
const MAX_REFUNDS = 500;

/**
 * Safety net for refunds the portal never recorded (the refund notification was lost, or arrived before refunds were
 * read from Stripe): looks at the last 30 days of refunds and runs each charge through the same handler as the live
 * notification, which skips refunds it has already seen. So it updates the bill's refunded total and takes back
 * commission exactly once per refund, and does nothing when everything is already recorded.
 */
export async function catchUpRefunds(opts: { stripe?: Stripe; deps?: WebhookDeps; now?: Date } = {}): Promise<{ charges: number; refunds: number }> {
  const stripe = opts.stripe ?? getStripe();
  const deps = opts.deps ?? defaultWebhookDeps();
  const since = Math.floor(((opts.now ?? new Date()).getTime() - LOOKBACK_DAYS * 86400_000) / 1000);
  const chargeIds = new Set<string>();
  let refunds = 0;
  for await (const r of stripe.refunds.list({ created: { gte: since }, limit: 100 })) {
    if (++refunds > MAX_REFUNDS) break;
    if (r.status === "failed" || r.status === "canceled") continue;
    const id = typeof r.charge === "string" ? r.charge : r.charge?.id;
    if (id) chargeIds.add(id);
  }
  for (const id of chargeIds) await onChargeRefunded(await stripe.charges.retrieve(id), deps);
  return { charges: chargeIds.size, refunds: Math.min(refunds, MAX_REFUNDS) };
}
