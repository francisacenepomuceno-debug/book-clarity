import type { Package } from "@prisma/client";
import { db } from "@/lib/db";
import { requirePermission } from "@/auth/permissions";

export type PackageCardStats = {
  /** Active clients whose main package this is. */
  clients: number;
  direct: number;
  ace: number;
  /** Direct clients × the list price (a Custom package has no list price, so null). */
  revenueCents: number | null;
  /** Share of all active clients who have a package. */
  sharePct: number;
  /** "popular": the most clients. "best": the most monthly revenue. */
  badges: ("popular" | "best")[];
};

/** What the Packages page shows on each plan card. */
export async function packageCardStats(packages: Package[]): Promise<Map<string, PackageCardStats>> {
  await requirePermission("ace.manage");
  const groups = await db.client.groupBy({
    by: ["packageId", "type"],
    where: { endedAt: null, status: { not: "ENDED" }, packageId: { not: null } },
    _count: { _all: true },
  });
  const count = (id: string, type: "DIRECT" | "ACE") => groups.find((g) => g.packageId === id && g.type === type)?._count._all ?? 0;
  const total = groups.reduce((n, g) => n + g._count._all, 0);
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
