import type { Package } from "@prisma/client";
import { db } from "@/lib/db";
import { requirePermission } from "@/auth/permissions";

export type PackageCardStats = {
  /** Active clients on this package: their main package, or one of their other subscriptions. */
  clients: number;
  direct: number;
  ace: number;
  /** Direct clients × the list price (a Custom package has no list price, so null). */
  revenueCents: number | null;
  /** Share of the active clients who have a package. A client on two packages counts in both. */
  sharePct: number;
  /** Who they are, by name, with a link to the client page (that package's own subscription when it is an extra one). */
  people: { name: string; href: string }[];
  /** "popular": the most clients. "best": the most monthly revenue. */
  badges: ("popular" | "best")[];
};

/** What the Packages page shows on each plan card. */
export async function packageCardStats(packages: Package[]): Promise<Map<string, PackageCardStats>> {
  await requirePermission("ace.manage");
  const live = { endedAt: null, status: { not: "ENDED" as const } };
  const person = (c: { id: string; name: string; companyName: string | null }, subscriptionId: string | null) => ({ name: c.companyName || c.name, href: `/clients/${subscriptionId ?? c.id}` });
  const [mains, extras] = await Promise.all([
    db.client.findMany({ where: { ...live, packageId: { not: null } }, select: { id: true, type: true, packageId: true, name: true, companyName: true, stripeSubscriptionId: true } }),
    // A client can pay for several packages, each its own subscription (e.g. bookkeeping plus a Custom AP/AR one).
    db.clientSubscription.findMany({ where: { packageId: { not: null }, endedAt: null, client: live }, select: { packageId: true, stripeSubscriptionId: true, client: { select: { id: true, type: true, name: true, companyName: true } } } }),
  ]);
  const byPackage = new Map<string, Map<string, { type: "DIRECT" | "ACE"; name: string; href: string }>>();
  const add = (packageId: string | null, c: { id: string; type: "DIRECT" | "ACE"; name: string; companyName: string | null }, subscriptionId: string | null) => {
    if (!packageId) return;
    if (!byPackage.has(packageId)) byPackage.set(packageId, new Map());
    const m = byPackage.get(packageId)!;
    // A client's own main-package row wins over its subscription row, so each client is listed once.
    if (!m.has(c.id)) m.set(c.id, { type: c.type, ...person(c, subscriptionId) });
  };
  for (const c of mains) add(c.packageId, c, c.stripeSubscriptionId);
  for (const e of extras) add(e.packageId, e.client, e.stripeSubscriptionId);
  const count = (id: string, type: "DIRECT" | "ACE") => [...(byPackage.get(id)?.values() ?? [])].filter((c) => c.type === type).length;
  const total = new Set([...byPackage.values()].flatMap((m) => [...m.keys()])).size;
  const stats = new Map<string, PackageCardStats>();
  for (const p of packages) {
    const direct = count(p.id, "DIRECT");
    const ace = count(p.id, "ACE");
    stats.set(p.id, {
      clients: direct + ace,
      direct,
      ace,
      revenueCents: p.isCustom ? null : direct * p.monthlyPriceCents,
      sharePct: total ? Math.round(((direct + ace) / total) * 100) : 0,
      people: [...(byPackage.get(p.id)?.values() ?? [])].map(({ name, href }) => ({ name, href })).sort((a, b) => a.name.localeCompare(b.name)),
      badges: [],
    });
  }
  const most = Math.max(0, ...[...stats.values()].map((s) => s.clients));
  const top = Math.max(0, ...[...stats.values()].map((s) => s.revenueCents ?? 0));
  for (const s of stats.values()) {
    if (most > 0 && s.clients === most) s.badges.push("popular");
    if (top > 0 && s.revenueCents === top) s.badges.push("best");
  }
  return stats;
}
