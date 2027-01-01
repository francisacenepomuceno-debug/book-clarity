import { HIDDEN, STAYING } from "@/billing/cancelNote";
import { STAGES, currentStage, parseChecks, stageLabel } from "@/domain/offboarding";
import { db } from "@/lib/db";
import { requirePermission } from "@/auth/permissions";
import { getLiveSnapshot } from "@/stripe/liveSnapshot";
import { withPricing } from "@/clients/queries";
import type { LiveClientRow } from "@/stripe/mapSubscription";
import { fmtDate } from "@/lib/format";
import { periodOf } from "@/domain/periods";
import type Stripe from "stripe";
import { getStripe } from "@/stripe/client";
import { formatUsd } from "@/lib/money";

const TZ = process.env.BUSINESS_TZ ?? "America/New_York";

/** The bi-weekly account status report: who pays what, who is pending, ACE clients not yet on direct billing, and the potential monthly revenue. */

export type LiveLine = Pick<LiveClientRow, "subscriptionId" | "name" | "companyName" | "status" | "packageName" | "packageMonthlyCents" | "nextChargeDate" | "clientType" | "pastDueSince">;
export type AceLine = { name: string; company: string | null; plan: string; monthlyCents: number; endsAt: Date | null; note: string; decision?: string | null; answeredAt?: Date | null; /** When the client (or an Owner for them) asked not to continue. */ requestedAt?: Date | null };
/** A direct client who cancelled (or is set to end), or an ACE client who chose not to continue. */
export type CancelLine = { subscriptionId?: string; client: string; business: string; plan: string; monthlyCents: number; kind: "Cancelled" | "Scheduled to end" | "ACE: not continuing" | "Paused (not cancelled)" | "Account merge (not leaving)" | "Discount ending (staying)" | "Price change (not leaving)"; /** What staff set on the row (CANCELLED/PAUSE/MERGE/DISCOUNT), when set. */ noteKind?: string | null; /** When it ends, or ended. */ date: Date | null; /** When the cancellation (or the decision not to continue) was requested; null if not recorded. */ requestedAt?: Date | null; reason: string; /** Where the client's offboarding stands, e.g. "Step 2 of 5: Tell the team", "Done", or null when there is none. */ offboarding?: string | null };
export type ForecastRow = { client: string; business: string; plan: string; monthlyCents: number; billDate: Date | null; basis: string; /** Set when a scheduled price change applies by the bill date, e.g. "$4,500.00 to $4,400.00". */ priceNote?: string };
/** A price Stripe has scheduled for a subscription from a date (a subscription schedule phase), as the monthly package amount. */
/** True when the row is a client leaving (not a pause, merge or ending discount). */
export const isLeaving = (c: CancelLine) => c.kind === "Cancelled" || c.kind === "Scheduled to end" || c.kind === "ACE: not continuing";
export type PriceChange = { at: Date; cents: number };
/** One calendar week (Monday to Sunday, clipped to the month) of a forecast. */
export type WeekRow = { label: string; startDay: number; endDay: number; past: boolean; clients: number; expectedCents: number; possibleCents: number; bestCents: number; /** The clients and payments in this week, by bill date. */ items: ForecastRow[] };
export type Forecast = {
  monthLabel: string;
  /** Week by week (Monday to Sunday). Clients with no bill date yet are in `undated`. */
  weeks: WeekRow[];
  undated: { clients: number; cents: number; items: ForecastRow[] };
  rows: ForecastRow[];
  /** Billing as usual (good-standing clients not ending, plus ACE clients who said they will continue). */
  confirmedCents: number;
  /** Could still happen: pending clients starting, past-due or at-risk clients paying, ACE clients who have not decided. */
  possibleCents: number;
  bestCaseCents: number;
  /** Clients who will not bill that month because they are ending or not continuing. */
  lostCents: number;
  lostCount: number;
  /** Change from this month's active revenue to the confirmed forecast. */
  changeCents: number;
};
export type Extras = {
  lastPaid: Map<string, Date>;
  /** Per subscription: the due date of an emailed invoice that is still unpaid (see `openInvoiceDue`). */
  openDue?: Map<string, Date>;
  /** Per subscription: signed the agreement / paid the onboarding fee. */
  onboarding: Map<string, { signed: boolean; feePaid: boolean }>;
  /** Per subscription: where they pay, when not through Stripe. */
  outside: Map<string, string>;
  /** Per subscription: Stripe will end it at this date. */
  cancelAt?: Map<string, Date>;
  /** Per subscription: monthly prices Stripe has scheduled for later (oldest first). */
  priceChanges?: Map<string, PriceChange[]>;
  /** Direct clients cancelled this month or scheduled to end (from the portal's subscription records). */
  cancelled?: CancelLine[];
  /** Rows staff hid from the cancelled table (a price change, not a cancellation); shown to editors so it can be undone. */
  hiddenCancelled?: CancelLine[];
};

export type ReportRow = { client: string; business: string; plan: string; monthlyCents: number; lastPaid: Date | null; nextInvoice: Date | null; /** Due date of an unpaid emailed invoice, when there is one (then it comes before `nextInvoice`). */ openDue: Date | null; status: string; notes: string };
/** What the next-invoice cell says when an unpaid invoice is already due: "Due Jan 6, 2027" (else null: show the next recurring date). */
export const dueText = (x: Pick<ReportRow, "openDue">): string | null => (x.openDue ? `Due ${fmtDate(x.openDue)}` : null);
type Tally = { clients: number; cents: number };
/** One package: how many clients and how much monthly revenue in each group, and in all three together. */
export type PackageRow = { name: string; active: Tally; pending: Tally; ace: Tally; clients: number; cents: number };
export type BiweeklyReport = {
  generatedAt: Date;
  active: ReportRow[];
  pending: ReportRow[];
  ace: AceLine[];
  paused: ReportRow[];
  /** Cancelled this month, set to end, or ACE clients who chose not to continue. */
  cancelled: CancelLine[];
  hiddenCancelled: CancelLine[];
  monthLabel: string;
  forecast: Forecast;
  /** The same forecast for the current month (week by week). */
  forecastThisMonth: Forecast;
  totals: { activeCents: number; pendingCents: number; aceCents: number; totalCents: number };
  packages: PackageRow[];
};

/** What each group in the Packages table means (shown under it in the page and the PDF). */
export const GROUP_DESCRIPTIONS = [
  { label: "Active clients (paying now)", text: "clients on direct billing who are in good standing, past due or at risk." },
  { label: "Pending clients (not paying yet)", text: "they've signed up but haven't finished starting. Their first monthly fee or agreement is still outstanding." },
  { label: "ACE clients (not paying monthly yet)", text: "their first six months were prepaid through ACE, and they haven't moved to monthly billing." },
] as const;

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
  const line = (r: LiveLine, notes: string[]): ReportRow => {
    const openDue = x.openDue?.get(r.subscriptionId) ?? null;
    return {
      client: r.name,
      business: r.companyName ?? "",
      plan: planOf(r.packageName),
      monthlyCents: r.packageMonthlyCents,
      lastPaid: x.lastPaid.get(r.subscriptionId) ?? null,
      nextInvoice: r.nextChargeDate,
      openDue,
      status: STATUS_TEXT[r.status] ?? r.status,
      notes: [...notes, openDue && r.nextChargeDate && fmtDate(openDue) !== fmtDate(r.nextChargeDate) ? `Next invoice after that: ${fmtDate(r.nextChargeDate)}` : ""].filter(Boolean).join(". "),
    };
  };
  const direct = rows.filter((r) => r.clientType !== "ACE");
  const outside = (r: LiveLine) => (x.outside.has(r.subscriptionId) ? `Pays outside Stripe (${x.outside.get(r.subscriptionId)})` : "");
  const later = (r: LiveLine) => {
    const c = (x.priceChanges?.get(r.subscriptionId) ?? []).find((p) => p.at > now && p.cents !== r.packageMonthlyCents);
    return c ? `Price changes to ${formatUsd(c.cents)} on ${fmtDate(c.at)}` : "";
  };
  const ends = (r: LiveLine) => { const d = x.cancelAt?.get(r.subscriptionId); return d ? `Ends ${fmtDate(d)}` : ""; };
  const active = direct.filter((r) => ACTIVE.has(r.status)).map((r) => line(r, [r.status === "PAST_DUE" && r.pastDueSince ? `Past due since ${fmtDate(r.pastDueSince)}` : "", ends(r), later(r), outside(r)])).sort(byClient);
  const pending = direct
    .filter((r) => PENDING.has(r.status))
    .map((r) => {
      const o = x.onboarding.get(r.subscriptionId);
      return line(r, [o ? (o.signed ? "Agreement signed" : "Agreement not signed") : "", o ? (o.feePaid ? "Onboarding fee paid" : "Onboarding fee not paid") : ""]);
    })
    .sort(byClient);
  const paused = direct.filter((r) => HELD.has(r.status)).map((r) => line(r, [outside(r)])).sort(byClient);
  const month = periodOf("month", now, TZ);
  const next = periodOf("month", month.end, TZ);
  // ACE clients who chose not to continue are listed as cancelled, not as waiting to move to direct billing.
  const aceEnding = ace.filter((a) => a.decision === "ENDING");
  const aceStaying = ace.filter((a) => a.decision !== "ENDING");
  const aceSorted = [...aceStaying].sort((a, b) => a.name.localeCompare(b.name));
  const aceCancels: CancelLine[] = aceEnding.map((a) => ({ client: a.name, business: a.company ?? "", plan: planOf(a.plan), monthlyCents: a.monthlyCents, kind: "ACE: not continuing", date: a.endsAt, requestedAt: a.requestedAt ?? a.answeredAt ?? null, reason: a.note }));
  const cancelled = [...(x.cancelled ?? []), ...aceCancels].sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0) || a.client.localeCompare(b.client));
  const totals = { activeCents: sum(active), pendingCents: sum(pending), aceCents: sum(aceSorted), totalCents: 0 };
  totals.totalCents = totals.activeCents + totals.pendingCents + totals.aceCents;

  const pk = new Map<string, Omit<PackageRow, "name">>();
  const tally = (group: "active" | "pending" | "ace", plan: string, cents: number) => {
    const p = pk.get(plan) ?? { active: { clients: 0, cents: 0 }, pending: { clients: 0, cents: 0 }, ace: { clients: 0, cents: 0 }, clients: 0, cents: 0 };
    p[group].clients++;
    p[group].cents += cents;
    p.clients++;
    p.cents += cents;
    pk.set(plan, p);
  };
  for (const r of active) tally("active", r.plan, r.monthlyCents);
  for (const r of pending) tally("pending", r.plan, r.monthlyCents);
  for (const a of aceSorted) tally("ace", planOf(a.plan), a.monthlyCents);
  const packages: PackageRow[] = [...PLANS, "Custom"].filter((n) => pk.has(n)).map((n) => ({ name: n, ...pk.get(n)! }));
  const fc = { direct, ace: aceSorted, aceEnding, cancelAt: x.cancelAt ?? new Map(), priceChanges: x.priceChanges ?? new Map(), activeCents: totals.activeCents, now };
  const forecast = buildForecast({ ...fc, target: next, current: false });
  const forecastThisMonth = buildForecast({ ...fc, target: month, current: true });
  return { generatedAt: now, active, pending, ace: aceSorted, paused, cancelled, hiddenCancelled: x.hiddenCancelled ?? [], monthLabel: month.label, forecast, forecastThisMonth, totals, packages };
}

/**
 * Read from Stripe (read-only) for a cancelled or ending subscription: what it charges each month, when the cancellation
 * was requested (Stripe's canceled_at is the day it was asked for, even when it ends at the period's end), and why when
 * Stripe ended it itself (failed payment, chargeback) rather than someone asking. Null fields when it can't be read.
 */
async function cancelInfo(subscriptionId: string): Promise<{ cents: number | null; requestedAt: Date | null; note: string }> {
  try {
    const sub = await getStripe().subscriptions.retrieve(subscriptionId);
    const cents = sub.items.data.reduce((n, it) => n + (it.price.recurring?.interval === "month" ? (it.price.unit_amount ?? 0) * (it.quantity ?? 1) : 0), 0);
    const why = sub.cancellation_details?.reason;
    const byStripe = why === "payment_failed" ? "Ended by Stripe: payment failed" : why === "payment_disputed" ? "Ended by Stripe: payment disputed" : "";
    return { cents: cents > 0 ? cents : null, requestedAt: byStripe || !sub.canceled_at ? null : new Date(sub.canceled_at * 1000), note: byStripe };
  } catch {
    return { cents: null, requestedAt: null, note: "" };
  }
}

/** Prices Stripe has scheduled for later, from subscription schedules (read-only): the monthly amount of each future phase. */
async function scheduledPrices(subscriptionIds: string[]): Promise<Map<string, PriceChange[]>> {
  const want = new Set(subscriptionIds);
  const out = new Map<string, PriceChange[]>();
  try {
    const stripe = getStripe();
    const amountOf = async (price: string | Stripe.Price | Stripe.DeletedPrice): Promise<number> => {
      const p = typeof price === "string" ? await stripe.prices.retrieve(price) : price;
      if (p.deleted) return 0;
      return p.recurring?.interval === "month" ? p.unit_amount ?? 0 : 0;
    };
    for await (const sch of stripe.subscriptionSchedules.list({ limit: 100, expand: ["data.phases.items.price"] })) {
      const sid = typeof sch.subscription === "string" ? sch.subscription : sch.subscription?.id;
      if (!sid || !want.has(sid) || (sch.status !== "active" && sch.status !== "not_started")) continue;
      const changes: PriceChange[] = [];
      for (const ph of sch.phases) {
        let cents = 0;
        for (const it of ph.items) cents += (await amountOf(it.price)) * (it.quantity ?? 1);
        if (cents > 0) changes.push({ at: new Date(ph.start_date * 1000), cents });
      }
      out.set(sid, changes.sort((a, b) => a.at.getTime() - b.at.getTime()));
    }
  } catch (e) {
    console.error("[biweekly] could not read scheduled prices:", (e as Error).message);
  }
  return out;
}

/** Same day of the month in the target month (the 31st becomes the month's last day). */
function sameDayIn(from: Date | null, target: { start: Date; end: Date }): Date | null {
  if (!from) return null;
  const day = Number(new Intl.DateTimeFormat("en-US", { timeZone: TZ, day: "numeric" }).format(from));
  const lastDay = Math.round((target.end.getTime() - target.start.getTime()) / 86400_000);
  return new Date(target.start.getTime() + (Math.min(day, lastDay) - 1) * 86400_000 + 12 * 3600_000);
}

const SURE = new Set(["Active", "ACE continuing"]);
const MON = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const dayOf = (d: Date) => Number(new Intl.DateTimeFormat("en-US", { timeZone: TZ, day: "numeric" }).format(d));
const dowMon = (d: Date) => MON.indexOf(new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" }).format(d));

/** Splits a month's forecast rows into Monday to Sunday weeks (clipped to the month) by bill date. */
function weeksOf(rows: ForecastRow[], target: { start: Date; end: Date }, today: Date): { weeks: WeekRow[]; undated: { clients: number; cents: number; items: ForecastRow[] } } {
  const first = dowMon(target.start);
  const last = Math.round((target.end.getTime() - target.start.getTime()) / 86400_000);
  const mon = new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short" }).format(target.start);
  const weeks: WeekRow[] = Array.from({ length: Math.ceil((first + last) / 7) }, (_, w) => {
    const startDay = Math.max(1, w * 7 - first + 1);
    const endDay = Math.min(last, w * 7 - first + 7);
    const endsAt = target.start.getTime() + endDay * 86400_000;
    return { label: `${mon} ${startDay}${endDay > startDay ? `-${endDay}` : ""}`, startDay, endDay, past: endsAt <= today.getTime(), clients: 0, expectedCents: 0, possibleCents: 0, bestCents: 0, items: [] };
  });
  const undated = { clients: 0, cents: 0, items: [] as ForecastRow[] };
  for (const r of rows) {
    if (!r.billDate) { undated.clients++; undated.cents += r.monthlyCents; undated.items.push(r); continue; }
    const w = weeks[Math.min(weeks.length - 1, Math.max(0, Math.floor((dayOf(r.billDate) - 1 + first) / 7)))]!;
    w.clients++;
    w.items.push(r);
    if (SURE.has(r.basis)) w.expectedCents += r.monthlyCents; else w.possibleCents += r.monthlyCents;
    w.bestCents += r.monthlyCents;
  }
  for (const w of weeks) w.items.sort((a, b) => (a.billDate?.getTime() ?? 0) - (b.billDate?.getTime() ?? 0) || a.client.localeCompare(b.client));
  return { weeks, undated };
}

/** The forecast for one month (the next one, or the current one when `current` is set). */
function buildForecast(i: {
  direct: LiveLine[]; ace: AceLine[]; aceEnding: AceLine[];
  cancelAt: Map<string, Date>; priceChanges: Map<string, PriceChange[]>; target: { start: Date; end: Date; label: string }; current: boolean; activeCents: number; now: Date;
}): Forecast {
  const rows: ForecastRow[] = [];
  let lostCents = 0;
  let lostCount = 0;
  const lost = (c: number) => { lostCents += c; lostCount++; };
  for (const r of i.direct) {
    if (!ACTIVE.has(r.status)) continue;
    const billDate = sameDayIn(r.nextChargeDate, i.target);
    const ends = i.cancelAt.get(r.subscriptionId);
    if (ends && (!billDate || ends <= billDate)) { lost(r.packageMonthlyCents); continue; }
    const basis = r.status === "PAST_DUE" ? "Past due" : r.status === "AT_RISK" ? "At risk" : "Active";
    // A price Stripe has scheduled to start by the bill date replaces today's rate.
    const change = billDate ? [...(i.priceChanges.get(r.subscriptionId) ?? [])].filter((p) => p.at <= billDate).pop() : undefined;
    const cents = change ? change.cents : r.packageMonthlyCents;
    rows.push({ client: r.name, business: r.companyName ?? "", plan: planOf(r.packageName), monthlyCents: cents, billDate, basis, ...(change && cents !== r.packageMonthlyCents ? { priceNote: `${formatUsd(r.packageMonthlyCents)} to ${formatUsd(cents)}` } : {}) });
  }
  for (const r of i.direct) if (PENDING.has(r.status)) rows.push({ client: r.name, business: r.companyName ?? "", plan: planOf(r.packageName), monthlyCents: r.packageMonthlyCents, billDate: null, basis: "Pending start" });
  for (const a of i.ace) {
    // ACE clients whose prepaid months end by the end of the month start billing directly in it (this month: ending within it).
    if (!a.endsAt || a.endsAt >= i.target.end || (i.current && a.endsAt < i.target.start)) continue;
    rows.push({ client: a.name, business: a.company ?? "", plan: planOf(a.plan), monthlyCents: a.monthlyCents, billDate: a.endsAt, basis: a.decision === "CONTINUING" ? "ACE continuing" : "ACE undecided" });
  }
  for (const a of i.aceEnding) if (!a.endsAt || (a.endsAt < i.target.end && (!i.current || a.endsAt >= i.target.start))) lost(a.monthlyCents);
  rows.sort((a, b) => (a.billDate?.getTime() ?? Infinity) - (b.billDate?.getTime() ?? Infinity) || a.client.localeCompare(b.client));
  const confirmedCents = rows.filter((r) => SURE.has(r.basis)).reduce((n, r) => n + r.monthlyCents, 0);
  const possibleCents = rows.filter((r) => !SURE.has(r.basis)).reduce((n, r) => n + r.monthlyCents, 0);
  return { monthLabel: i.target.label, ...weeksOf(rows, i.target, i.now), rows, confirmedCents, possibleCents, bestCaseCents: confirmedCents + possibleCents, lostCents, lostCount, changeCents: confirmedCents - i.activeCents };
}

/**
 * Unpaid emailed invoices (they carry a due date): per subscription, the earliest due date. A subscription's "next
 * invoice" date is its next recurring bill, so this is how the report shows a bill that is already out and unpaid.
 */
export async function openInvoiceDue(subscriptionIds: string[]): Promise<Map<string, Date>> {
  const open = await db.invoice.findMany({
    where: { stripeSubscriptionId: { in: subscriptionIds }, status: "open", kind: "SUBSCRIPTION", dueAt: { not: null } },
    orderBy: { dueAt: "asc" },
    select: { stripeSubscriptionId: true, dueAt: true },
  });
  const due = new Map<string, Date>();
  for (const i of open) if (i.stripeSubscriptionId && i.dueAt && !due.has(i.stripeSubscriptionId)) due.set(i.stripeSubscriptionId, i.dueAt);
  return due;
}

/** "Done", or "Step 2 of 5: Tell the team" for an offboarding's current stage. */
export function offboardingText(o: { checks: unknown; completedAt: Date | null }): string {
  if (o.completedAt) return "Done";
  const cur = currentStage(parseChecks(o.checks));
  if (cur === "done") return "Done";
  return `Step ${STAGES.findIndex((x) => x.key === cur) + 1} of ${STAGES.length}: ${stageLabel(cur)}`;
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

  const month = periodOf("month", new Date(), TZ);
  const aceClients = await db.client.findMany({
    where: { type: "ACE", OR: [{ status: { in: ["PREPAID_ACE", "ACE_AWAITING_DECISION", "CONTINUING_AWAITING_PM"] }, OR: [{ endedAt: null }, { endedAt: { gte: month.start } }] }, { status: "ENDED", endedAt: { gte: month.start } }] },
    select: { id: true, name: true, companyName: true, status: true, acePrepaidUntil: true, endedAt: true, continuationDecision: true, clientAnswer: true, clientAnsweredAt: true, package: { select: { name: true, monthlyPriceCents: true } } },
  });
  // When an Owner recorded the end (audit), for clients who did not answer "no" themselves.
  const endAudit = new Map<string, Date>();
  for (const e of await db.auditLog.findMany({ where: { action: "ace_ending", entityId: { in: aceClients.map((c) => c.id) } }, orderBy: { at: "asc" }, select: { entityId: true, at: true } })) if (!endAudit.has(e.entityId)) endAudit.set(e.entityId, e.at);
  const ace: AceLine[] = aceClients.map((c) => ({
    name: c.name,
    company: c.companyName,
    plan: c.package?.name ?? "Custom",
    monthlyCents: c.package?.monthlyPriceCents ?? 0,
    endsAt: c.continuationDecision === "ENDING" || c.status === "ENDED" ? c.endedAt ?? c.acePrepaidUntil : c.acePrepaidUntil,
    decision: c.status === "ENDED" ? "ENDING" : c.continuationDecision,
    answeredAt: c.clientAnsweredAt,
    requestedAt: c.clientAnswer === "NO" ? c.clientAnsweredAt : endAudit.get(c.id) ?? c.clientAnsweredAt,
    note: c.continuationDecision === "ENDING" || c.status === "ENDED" ? "Chose not to continue after ACE" : c.status === "PREPAID_ACE" ? "" : c.status === "ACE_AWAITING_DECISION" ? "ACE ended: awaiting decision" : "Continuing: awaiting payment method",
  }));

  const subs = await db.clientSubscription.findMany({
    where: { client: { type: "DIRECT" }, OR: [{ endedAt: { gte: month.start } }, { endedAt: null, cancelAt: { not: null } }] },
    select: { stripeSubscriptionId: true, endedAt: true, cancelAt: true, cancelReason: true, cancelRequestedAt: true, cancelKind: true, clientId: true, client: { select: { name: true, companyName: true, stripeCustomerId: true } }, package: { select: { name: true, monthlyPriceCents: true } }, productName: true },
  });
  const liveBy = new Map(rows.map((r) => [r.subscriptionId, r]));
  const cancelAt = new Map(subs.filter((s) => !s.endedAt && s.cancelAt && !STAYING.has(s.cancelKind ?? "")).map((s) => [s.stripeSubscriptionId, s.cancelAt!]));
  // Where each leaving client's offboarding stands (the open one, else the latest finished; a called-off one is ignored).
  const offs = await db.offboarding.findMany({ where: { clientId: { in: [...new Set(subs.map((x) => x.clientId))] }, withdrawnAt: null }, orderBy: { createdAt: "asc" }, select: { clientId: true, checks: true, completedAt: true } });
  const offBy = new Map(offs.map((o) => [o.clientId, offboardingText(o)]));
  const cancelled: CancelLine[] = [];
  const hiddenCancelled: CancelLine[] = [];
  for (const s of subs) {
    const live = liveBy.get(s.stripeSubscriptionId);
    // An ended subscription is no longer in the live list, so read what it charged from Stripe (a Custom package has no list price).
    const info = await cancelInfo(s.stripeSubscriptionId);
    const monthlyCents = live?.packageMonthlyCents ?? info.cents ?? s.package?.monthlyPriceCents ?? 0;
    // Still billing on another subscription: an extra bill ended, not the client.
    const stillActive = !!s.endedAt && !!s.client.stripeCustomerId && rows.some((r) => r.customerId === s.client.stripeCustomerId && r.subscriptionId !== s.stripeSubscriptionId && ["CURRENT", "UNPAID", "PAST_DUE", "AT_RISK"].includes(r.status));
    (HIDDEN.has(s.cancelKind ?? "") ? hiddenCancelled : cancelled).push({
      subscriptionId: s.stripeSubscriptionId,
      client: s.client.name,
      business: s.client.companyName ?? "",
      plan: planOf(live?.packageName ?? s.package?.name ?? s.productName ?? ""),
      monthlyCents,
      kind: s.cancelKind === "PRICE" ? "Price change (not leaving)" : s.cancelKind === "PAUSE" ? "Paused (not cancelled)" : s.cancelKind === "MERGE" ? "Account merge (not leaving)" : s.cancelKind === "DISCOUNT" ? "Discount ending (staying)" : s.endedAt ? "Cancelled" : "Scheduled to end",
      noteKind: s.cancelKind,
      date: s.endedAt ?? s.cancelAt,
      requestedAt: s.cancelRequestedAt ?? info.requestedAt,
      offboarding: STAYING.has(s.cancelKind ?? "") || HIDDEN.has(s.cancelKind ?? "") || s.cancelKind === "PAUSE" ? null : offBy.get(s.clientId) ?? null,
      reason: s.cancelReason || info.note || (stillActive ? "One bill ended; client is still active on another" : ""),
    });
  }
  const priceChanges = await scheduledPrices(ids);
  return buildBiweekly(rows, ace, { lastPaid, openDue: await openInvoiceDue(ids), onboarding, outside, cancelAt, cancelled, hiddenCancelled, priceChanges });
}
