import type Stripe from "stripe";

/**
 * Stripe refuses to expand more than 4 levels of a property. These helpers fetch the deepest level with a second,
 * small request instead (a charge's processing fee; a subscription item's product).
 */
export async function chargeWithFee(charge: Stripe.Charge | null | undefined, stripe: Stripe): Promise<Stripe.Charge | null> {
  if (!charge || typeof charge !== "object") return null;
  const bt = charge.balance_transaction;
  if (typeof bt !== "string") return charge;
  try {
    return { ...charge, balance_transaction: await stripe.balanceTransactions.retrieve(bt) };
  } catch {
    return charge; // the method is still known; the fee is filled in later by the daily fee job
  }
}

/** Replaces string product ids on a list of subscriptions with the product objects (cached), so names can be matched. */
export async function withProducts(subs: Stripe.Subscription[], stripe: Stripe): Promise<Stripe.Subscription[]> {
  const cache = new Map<string, Stripe.Product | null>();
  for (const s of subs) {
    for (const i of s.items?.data ?? []) {
      const p = i.price.product;
      if (typeof p !== "string") continue;
      if (!cache.has(p)) cache.set(p, await stripe.products.retrieve(p).catch(() => null));
      const full = cache.get(p);
      if (full) (i.price as { product: unknown }).product = full;
    }
  }
  return subs;
}
