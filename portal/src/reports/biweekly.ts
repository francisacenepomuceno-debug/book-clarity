import { db } from "@/lib/db";
import { requirePermission } from "@/auth/permissions";
import { getLiveSnapshot } from "@/stripe/liveSnapshot";
import { withPricing } from "@/clients/queries";
import type { LiveClientRow } from "@/stripe/mapSubscription";
import { fmtDate } from "@/lib/format";

/** The bi-weekly account status report: who pays what, who is pending, ACE clients not yet on direct billing, and the potential monthly revenue. */

export type LiveLine = Pick<LiveClientRow, "subscriptionId" | "name" | "companyName" | "status" | "packageName" | "packageMonthlyCents" | "nextChargeDate" | "clientType" | "pastDueSince">;
export type AceLine = { name: string; company: string | null; plan: string; monthlyCents: number; endsAt: Date | null; note: string };
export type Extras = {
  lastPaid: Map<string, Date>;
  /** Per subscription: signed the agreement / paid the onboarding fee. */
  onboarding: Map<string, { signed: boolean; feePaid: boolean }>;
  /** Per subscription: where they pay, when not through Stripe. */
  outside: Map<string, string>;
};

export type ReportRow = { client: string; business: string; plan: string; monthlyCents: number; lastPaid: Date | null; nextInvoice: Date | null; status: string; notes: string };
export type BiweeklyReport = {
  generatedAt: Date;
  active: ReportRow[];
  pending: ReportRow[];
  ace: AceLine[];
  paused: ReportRow[];
  totals: { activeCents: number; pendingCents: number; aceCents: number; totalCents: number };
  packages: { name: string; clients: number; cents: number }[];
};

const ACTIVE = new Set(["CURRENT", "UNPAID", "PAST_DUE", "AT_RISK"]);
const PENDING = new Set(["ONBOARDING", "NOT_STARTED"]);
const HELD = new Set(["PAUSED", "SUSPENDED"]);
const STATUS_TEXT: Record<string, string> = { CURRENT: "Good standing", UNPAID: "Unpaid this month", PAST_DUE: "Past due", AT_RISK: "At risk", PAUSED: "Paused", SUSPENDED: "Suspended (unpaid)", ONBOARDING: "Pending", NOT_STARTED: "Pending" };
const PLANS = ["Essentials", "Growth", "Enterprise"];

/** Essentials / Growth / Enterprise, or Custom for anything else. */
export function planOf(name: string): string {
  return PLANS.find((p) => name.toLowerCase().startsWith(p.toLowerCase())) ?? "Custom";
}

const byClient = (a: ReportRow, b: ReportRow) => a.client.localeCompare(b.client);
const sum = (xs: { monthlyCents: number }[]) => xs.reduce((n, x) => n + x.monthlyCents, 0);

/** Pure: turns live Stripe rows plus portal details into the report. */
export function buildBiweekly(rows: LiveLine[], ace: AceLine[], x: Extras, now: Date = new Date()): BiweeklyReport {
  const line = (r: LiveLine, notes: string[]): ReportRow => ({
    client: r.name,
    business: r.companyName ?? "",
    plan: planOf(r.packageName),
    monthlyCents: r.packageMonthlyCents,
    lastPaid: x.lastPaid.get(r.subscriptionId) ?? null,
    nextInvoice: r.nextChargeDate,
    status: STATUS_TEXT[r.status] ?? r.status,
    notes: notes.filter(Boolean).join(". "),
  });
  const direct = rows.filter((r) => r.clientType !== "ACE");
  const outside = (r: LiveLine) => (x.outside.has(r.subscriptionId) ? `Pays outside Stripe (${x.outside.get(r.subscriptionId)})` : "");
  const active = direct.filter((r) => ACTIVE.has(r.status)).map((r) => line(r, [r.status === "PAST_DUE" && r.pastDueSince ? `Past due since ${fmtDate(r.pastDueSince)}` : "", outside(r)])).sort(byClient);
  const pending = direct
    .filter((r) => PENDING.has(r.status))
    .map((r) => {
      const o = x.onboarding.get(r.subscriptionId);
      return line(r, [o ? (o.signed ? "Agreement signed" : "Agreement not signed") : "", o ? (o.feePaid ? "Onboarding fee paid" : "Onboarding fee not paid") : ""]);
    })
    .sort(byClient);
  const paused = direct.filter((r) => HELD.has(r.status)).map((r) => line(r, [outside(r)])).sort(byClient);
  const aceSorted = [...ace].sort((a, b) => a.name.localeCompare(b.name));
  const totals = { activeCents: sum(active), pendingCents: sum(pending), aceCents: sum(aceSorted), totalCents: 0 };
  totals.totalCents = totals.activeCents + totals.pendingCents + totals.aceCents;

  const pk = new Map<string, { clients: number; cents: number }>();
  for (const r of [...active, ...pending, ...aceSorted.map((a) => ({ plan: planOf(a.plan), monthlyCents: a.monthlyCents }))]) {
    const p = pk.get(r.plan) ?? { clients: 0, cents: 0 };
    p.clients++;
    p.cents += r.monthlyCents;
    pk.set(r.plan, p);
  }
  const packages = [...PLANS, "Custom"].filter((n) => pk.has(n)).map((n) => ({ name: n, ...pk.get(n)! }));
  return { generatedAt: now, active, pending, ace: aceSorted, paused, totals, packages };
}

/** Staff with Reports access: reads Stripe (read-only) and the portal, and builds the report. */
export async function loadBiweekly(): Promise<BiweeklyReport> {
  await requirePermission("reports.view");
  const snap = await getLiveSnapshot();
  const rows = await withPricing(snap.rows);
  const ids = rows.map((r) => r.subscriptionId);

  const paid = await db.invoice.groupBy({ by: ["stripeSubscriptionId"], where: { stripeSubscriptionId: { in: ids }, paidAt: { not: null }, amountPaidCents: { gt: 0 } }, _max: { paidAt: true } });
  const lastPaid = new Map(paid.filter((p) => p._max.paidAt).map((p) => [p.stripeSubscriptionId!, p._max.paidAt!]));

  const clients = await db.client.findMany({
    where: { OR: [{ stripeSubscriptionId: { in: ids } }, { subscriptions: { some: { stripeSubscriptionId: { in: ids } } } }] },
    select: { stripeSubscriptionId: true, paysOutsideStripe: true, outsidePaymentMethod: true, onboarding: { select: { signedAt: true, feePaidAt: true } }, subscriptions: { select: { stripeSubscriptionId: true } } },
  });
  const onboarding = new Map<string, { signed: boolean; feePaid: boolean }>();
  const outside = new Map<string, string>();
  for (const c of clients) {
    for (const sid of [c.stripeSubscriptionId, ...c.subscriptions.map((s) => s.stripeSubscriptionId)]) {
      if (!sid) continue;
      if (c.onboarding) onboarding.set(sid, { signed: !!c.onboarding.signedAt, feePaid: !!c.onboarding.feePaidAt });
      if (c.paysOutsideStripe) outside.set(sid, c.outsidePaymentMethod || "other");
    }
  }

  const aceClients = await db.client.findMany({
    where: { type: "ACE", status: { in: ["PREPAID_ACE", "ACE_AWAITING_DECISION", "CONTINUING_AWAITING_PM"] }, endedAt: null },
    select: { name: true, companyName: true, status: true, acePrepaidUntil: true, package: { select: { name: true, monthlyPriceCents: true } } },
  });
  const ace: AceLine[] = aceClients.map((c) => ({
    name: c.name,
    company: c.companyName,
    plan: c.package?.name ?? "Custom",
    monthlyCents: c.package?.monthlyPriceCents ?? 0,
    endsAt: c.acePrepaidUntil,
    note: c.status === "PREPAID_ACE" ? "" : c.status === "ACE_AWAITING_DECISION" ? "ACE ended: awaiting decision" : "Continuing: awaiting payment method",
  }));
  return buildBiweekly(rows, ace, { lastPaid, onboarding, outside });
}
