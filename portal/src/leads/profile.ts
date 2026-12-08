import { db } from "@/lib/db";
import { requirePermission } from "@/auth/permissions";
import { inTargetState, normalizeState } from "@/leads/domain";

export type LeadProfile = {
  clients: number;
  withPhoneAndEmail: number;
  byPackage: { name: string; count: number }[];
  byState: { state: string; count: number }[];
  /** Words that show up most in company names ("Roofing", "Siding", "Construction"). */
  keywords: { word: string; count: number }[];
  avgMonthlyCents: number | null;
};

const STOP = new Set(["llc", "inc", "co", "corp", "company", "the", "and", "of", "services", "service", "group", "enterprises", "solutions", "ltd", "pllc", "lp", "pa", "dba"]);

/** What the current clients have in common, to point the lead finder at the same kind of business. States: FL and GA by name, any other state grouped as "Other". */
export async function buildProfile(): Promise<LeadProfile> {
  await requirePermission("leads.view");
  const clients = await db.client.findMany({ where: { status: { in: ["CURRENT", "PAST_DUE", "UNPAID", "AT_RISK", "PREPAID_ACE", "ONBOARDING"] } }, include: { package: { select: { name: true, monthlyPriceCents: true } } } });
  const tally = <K extends string>(items: (K | null | undefined)[]) => {
    const m = new Map<K, number>();
    for (const k of items) if (k) m.set(k, (m.get(k) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const words = clients.flatMap((c) => (c.companyName ?? "").toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));
  const prices = clients.map((c) => c.package?.monthlyPriceCents).filter((n): n is number => !!n);
  return {
    clients: clients.length,
    withPhoneAndEmail: clients.filter((c) => c.email && c.phone).length,
    byPackage: tally(clients.map((c) => c.package?.name)).map(([name, count]) => ({ name, count })),
    byState: tally(clients.map((c) => (c.billingState?.trim() ? (inTargetState(normalizeState(c.billingState)) ? normalizeState(c.billingState) : "Other") : null))).map(([state, count]) => ({ state, count })).sort((a, b) => Number(a.state === "Other") - Number(b.state === "Other")),
    keywords: tally(words).filter(([, n]) => n >= 2).slice(0, 12).map(([word, count]) => ({ word, count })),
    avgMonthlyCents: prices.length ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length) : null,
  };
}
