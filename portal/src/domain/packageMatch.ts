import { classifyProduct } from "@/stripe/catalog";

export type PriceItem = { priceId: string; productName: string };
type PackageRef = { id: string; name: string; stripePriceId: string | null };

/** Pure: the portal package a Stripe subscription is on — by price ID first, then by product name. */
export function matchPackage(items: PriceItem[], packages: PackageRef[]): string | null {
  const byPrice = new Map(packages.filter((p) => p.stripePriceId).map((p) => [p.stripePriceId!, p.id]));
  for (const i of items) {
    const hit = byPrice.get(i.priceId);
    if (hit) return hit;
  }
  const byName = new Map(packages.map((p) => [p.name.trim().toLowerCase(), p.id]));
  // The Stripe product's own name first ("Enterprise Custom - AP/AR" or "... Package"), so a package with a longer name matches.
  for (const i of items) {
    const full = i.productName.trim().toLowerCase();
    const hit = byName.get(full) ?? byName.get(full.replace(/\s+package$/, ""));
    if (hit && classifyProduct(i.productName).kind === "package") return hit;
  }
  for (const i of items) {
    const c = classifyProduct(i.productName);
    if (c.kind !== "package") continue;
    const want = c.package.toLowerCase();
    const hit = byName.get(want);
    if (hit) return hit;
    // A Custom package named after what it is for ("Enterprise Custom - AP/AR"): the only one starting with that name.
    if (c.package === "Enterprise Custom") {
      const starts = packages.filter((p) => p.name.trim().toLowerCase().startsWith(want));
      if (starts.length === 1) return starts[0].id;
    }
  }
  return null;
}
