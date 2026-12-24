import type Stripe from "stripe";
import { db } from "@/lib/db";
import { withProducts } from "@/stripe/expand";
import { matchPackage, type PriceItem } from "@/domain/packageMatch";

export type PackageProposal = {
  clientId: string;
  name: string;
  email: string | null;
  ended: boolean;
  /** The Stripe products the client's subscription(s) were for. */
  products: string[];
  packageId: string | null;
  packageName: string | null;
  note: string;
};

const itemsOf = (sub: Stripe.Subscription): PriceItem[] =>
  sub.items.data.map((i) => ({ priceId: i.price.id, productName: typeof i.price.product === "object" && i.price.product && "name" in i.price.product ? (i.price.product as Stripe.Product).name : "" }));

/**
 * Clients with no package: looks at the Stripe subscription each one had and proposes the matching portal package
 * (same matching as the live sync: price ID first, then product name). Read-only against Stripe and the portal.
 */
export async function proposePackages(stripe: Stripe): Promise<PackageProposal[]> {
  const [clients, packages, perCustomer] = await Promise.all([
    db.client.findMany({ where: { packageId: null, stripeCustomerId: { not: null }, type: "DIRECT" }, include: { subscriptions: true }, orderBy: { name: "asc" } }),
    db.package.findMany({ where: { isCustom: false } }),
    db.client.groupBy({ by: ["stripeCustomerId"], where: { stripeCustomerId: { not: null } }, _count: { _all: true } }),
  ]);
  const shared = new Set(perCustomer.filter((g) => g._count._all > 1).map((g) => g.stripeCustomerId));
  const out: PackageProposal[] = [];
  for (const c of clients) {
    const base = { clientId: c.id, name: c.companyName || c.name, email: c.email, ended: !!c.endedAt, products: [] as string[], packageId: null as string | null, packageName: null as string | null };
    try {
      const subs = await withProducts((await stripe.subscriptions.list({ customer: c.stripeCustomerId!, status: "all", limit: 100 })).data, stripe);
      const own = new Set([c.stripeSubscriptionId, ...c.subscriptions.map((s) => s.stripeSubscriptionId)].filter(Boolean) as string[]);
      let mine = subs.filter((s) => own.has(s.id));
      if (mine.length === 0 && !shared.has(c.stripeCustomerId)) mine = subs;
      if (mine.length === 0) {
        out.push({ ...base, note: shared.has(c.stripeCustomerId) ? "Shares a Stripe customer with another company and no subscription is linked: set the package by hand." : "No Stripe subscription found." });
        continue;
      }
      // Newest first: the package they were on last.
      mine.sort((a, b) => (b.ended_at ?? b.created) - (a.ended_at ?? a.created));
      const products = [...new Set(mine.flatMap((s) => itemsOf(s).map((i) => i.productName)).filter(Boolean))];
      let hit: string | null = null;
      for (const s of mine) { hit = matchPackage(itemsOf(s), packages); if (hit) break; }
      const pkg = packages.find((p) => p.id === hit);
      out.push({ ...base, products, packageId: pkg?.id ?? null, packageName: pkg?.name ?? null, note: pkg ? "" : `No portal package matches (${products.join(", ") || "no product names"}): set it by hand.` });
    } catch (e) {
      out.push({ ...base, note: `Could not read Stripe: ${(e as Error).message}` });
    }
  }
  return out;
}

/** Sets the proposed package on every client that still has none. Returns how many were set. */
export async function applyPackages(proposals: PackageProposal[]): Promise<number> {
  let n = 0;
  for (const p of proposals) {
    if (!p.packageId) continue;
    const r = await db.client.updateMany({ where: { id: p.clientId, packageId: null }, data: { packageId: p.packageId } });
    n += r.count;
  }
  return n;
}
