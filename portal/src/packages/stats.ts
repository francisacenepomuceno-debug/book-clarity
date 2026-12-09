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
  /** "popular": the most clients. "best": the most monthly revenue. */
  badges: ("popular" | "best")[];
};

/** What the Packages page shows on each plan card. */
export async function packageCardStats(packages: Package[]): Promise<Map<string, PackageCardStats>> {
  await requirePermission("ace.manage");
  const live = { endedAt: null, status: { not: "ENDED" as const } };
  const [mains, extras] = await Promise.all([
    db.client.findMany({ where: { ...live, packageId: { not: null } }, select: { id: true, type: true, packageId: true } }),
    // A client can pay for several packages, each its own subscription (e.g. bookkeeping plus a Custom AP/AR one).
    db.clientSubscription.findMany({ where: { packageId: { not: null }, endedAt: null, client: live }, select: { packageId: true, client: { select: { id: true, type: true } } } }),
  ]);
  const byPackage = new Map<string, Map<string, "DIRECT" | "ACE">>();
  const add = (packageId: string | null, c: { id: string; type: "DIRECT" | "ACE" }) => {
    if (!packageId) return;
    if (!byPackage.has(packageId)) byPackage.set(packageId, new Map());
    byPackage.get(packageId)!.set(c.id, c.type);
  };
  for (const c of mains) add(c.packageId, c);
  for (const e of extras) add(e.packageId, e.client);
  const count = (id: string, type: "DIRECT" | "ACE") => [...(byPackage.get(id)?.values() ?? [])].filter((t) => t === type).length;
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
