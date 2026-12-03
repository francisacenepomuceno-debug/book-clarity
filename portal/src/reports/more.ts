import { db } from "@/lib/db";
import { periodOf, type Period } from "@/domain/periods";
import { nextStep } from "@/domain/onboarding";
import { stageOf } from "@/domain/pipeline";
import { AGING_BUCKETS, agingBucket, classifyMrrMove, pctOf, type AgingKey, type MrrMove } from "@/domain/finance";
import { PAST_DUE_AFTER_DAYS, clientStarts, revenue } from "@/reports/queries";

const DAY = 86400_000;
const inPeriod = (p: Period) => ({ gte: p.start, lt: p.end });
const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);

/* ---------- Receivables aging (as of now) ---------- */

export type ReceivableLine = { client: string; clientId: string | null; ended: boolean; what: string; owedCents: number; billedAt: Date; dueAt: Date; daysLate: number; bucket: AgingKey; paysOutside: boolean };

export async function receivables(now: Date) {
  const rows = await db.invoice.findMany({
    where: { status: { in: ["open", "uncollectible"] }, kind: { not: "ACE_BATCH" } },
    include: { client: true },
  });
  const lines: ReceivableLine[] = [];
  let clearingCents = 0;
  for (const i of rows) {
    const owed = i.totalCents - i.amountPaidCents;
    if (owed <= 0) continue;
    if (i.processingSince) { clearingCents += owed; continue; }
    const dueAt = i.dueAt ?? new Date(i.billedAt.getTime() + PAST_DUE_AFTER_DAYS * DAY);
    const daysLate = Math.floor((now.getTime() - dueAt.getTime()) / DAY);
    lines.push({
      client: i.client ? i.client.companyName || i.client.name : "Unknown client",
      clientId: i.clientId,
      ended: !!i.client?.endedAt,
      what: i.kind === "SUBSCRIPTION" ? "Monthly package" : i.kind === "ONBOARDING" ? "Onboarding fee" : "Other invoice",
      owedCents: owed,
      billedAt: i.billedAt,
      dueAt,
      daysLate,
      bucket: agingBucket(daysLate),
      paysOutside: !!i.client?.paysOutsideStripe,
    });
  }
  lines.sort((a, b) => b.daysLate - a.daysLate || b.owedCents - a.owedCents);
  const buckets = AGING_BUCKETS.map((b) => {
    const l = lines.filter((x) => x.bucket === b.key);
    return { key: b.key, label: b.label, count: l.length, cents: l.reduce((n, x) => n + x.owedCents, 0) };
  });
  return { lines, buckets, totalCents: lines.reduce((n, x) => n + x.owedCents, 0), clearingCents };
}

/* ---------- Churn, retention, MRR bridge ---------- */

export async function clientCounts(p: Period, now: Date) {
  const all = await clientStarts();
  const asOf = (t: Date) => all.filter((c) => c.date <= t && (!c.endedAt || c.endedAt > t)).length;
  const end = new Date(Math.min(p.end.getTime(), now.getTime()));
  const opening = asOf(new Date(p.start.getTime() - 1));
  const started = all.filter((c) => c.date >= p.start && c.date < p.end).length;
  const ended = all.filter((c) => c.endedAt && c.endedAt >= p.start && c.endedAt < p.end).length;
  return { opening, started, ended, closing: asOf(end), churnPct: pctOf(ended, opening) };
}

/** For each of the 12 months ending with the period: clients who started that month and how many are still here. */
export async function cohorts(p: Period, now: Date) {
  const all = await clientStarts();
  const last = periodOf("month", new Date(Math.min(p.end.getTime() - 1, now.getTime())), p.tz);
  const months: Period[] = [last];
  while (months.length < 12) months.unshift(periodOf("month", new Date(months[0].start.getTime() - 1), p.tz));
  return months.map((m) => {
    const c = all.filter((x) => x.date >= m.start && x.date < m.end);
    const kept = c.filter((x) => !x.endedAt).length;
    return { label: m.label, started: c.length, stillHere: kept, retentionPct: pctOf(kept, c.length) };
  });
}

async function mrrByClient(from: Date, to: Date) {
  const invoices = await db.invoice.findMany({ where: { kind: "SUBSCRIPTION", status: { notIn: ["void", "draft"] }, billedAt: { gte: from, lt: to }, clientId: { not: null } } });
  const m = new Map<string, number>();
  for (const i of invoices) add(m, i.clientId!, i.subtotalCents - i.discountCents - i.cardFeeCents - i.onboardingCents);
  return m;
}

export type Bridge = {
  openingLabel: string; closingLabel: string; closingPartial: boolean;
  openingCents: number; closingCents: number;
  moves: Record<Exclude<MrrMove, "flat">, { count: number; cents: number }>;
  clients: { name: string; move: MrrMove; fromCents: number; toCents: number }[];
};

/** MRR from the opening month to the closing month, explained client by client. Years compare last December to the last month. */
export async function mrrBridge(p: Period, now: Date): Promise<Bridge> {
  const closing = periodOf("month", new Date(Math.min(p.end.getTime() - 1, now.getTime())), p.tz);
  const opening = p.kind === "year" ? periodOf("month", new Date(p.start.getTime() - 1), p.tz) : periodOf("month", new Date(closing.start.getTime() - 1), p.tz);
  const [o, c] = await Promise.all([mrrByClient(opening.start, opening.end), mrrByClient(closing.start, closing.end)]);
  const ids = [...new Set([...o.keys(), ...c.keys()])];
  const clients = await db.client.findMany({ where: { id: { in: ids } } });
  const info = new Map(clients.map((x) => [x.id, x]));
  const moves = {
    new: { count: 0, cents: 0 }, expansion: { count: 0, cents: 0 }, contraction: { count: 0, cents: 0 },
    cancelled: { count: 0, cents: 0 }, paused: { count: 0, cents: 0 }, unbilled: { count: 0, cents: 0 },
  };
  const lines: Bridge["clients"] = [];
  let openingCents = 0, closingCents = 0;
  for (const id of ids) {
    const a = o.get(id) ?? 0, b = c.get(id) ?? 0;
    const cl = info.get(id);
    openingCents += a; closingCents += b;
    const move = classifyMrrMove(a, b, { ended: !!cl?.endedAt, paused: !!cl?.pausedAt });
    if (move === "flat") continue;
    moves[move].count += 1;
    moves[move].cents += b - a;
    lines.push({ name: cl ? cl.companyName || cl.name : "Unknown client", move, fromCents: a, toCents: b });
  }
  lines.sort((x, y) => Math.abs(y.toCents - y.fromCents) - Math.abs(x.toCents - x.fromCents));
  return { openingLabel: opening.label, closingLabel: closing.label, closingPartial: closing.end > now, openingCents, closingCents, moves, clients: lines };
}

/* ---------- Onboarding funnel ---------- */

export const FUNNEL_STEPS = [
  { key: "started", label: "Started (link sent)" },
  { key: "details", label: "Entered details" },
  { key: "signed", label: "Signed the agreement" },
  { key: "intake", label: "Filled in the questionnaire" },
  { key: "paid", label: "Paid or set up the onboarding fee (Direct only)" },
  { key: "call", label: "Booked the onboarding call" },
  { key: "done", label: "Finished onboarding" },
] as const;
type FunnelKey = (typeof FUNNEL_STEPS)[number]["key"];

export async function funnel(p: Period) {
  const rows = await db.onboarding.findMany({ where: { createdAt: inPeriod(p) }, include: { client: true } });
  const at = (o: (typeof rows)[number], k: FunnelKey): Date | null =>
    k === "started" ? o.createdAt : k === "details" ? (o.details != null ? o.createdAt : null) : k === "signed" ? o.signedAt : k === "intake" ? o.intakeAt
      : k === "paid" ? (o.client.type === "DIRECT" ? o.feePaidAt ?? o.feeSubmittedAt : null) : k === "call" ? o.callBookedAt : o.completedAt;
  const direct = rows.filter((o) => o.client.type === "DIRECT").length;
  const steps = FUNNEL_STEPS.map((s) => {
    const reached = rows.filter((o) => (s.key === "details" ? o.details != null : at(o, s.key) !== null));
    const base = s.key === "paid" ? direct : rows.length;
    const days = reached.filter((o) => s.key !== "details" && s.key !== "started").map((o) => (at(o, s.key)!.getTime() - o.createdAt.getTime()) / DAY);
    return { key: s.key, label: s.label, count: reached.length, pct: pctOf(reached.length, base), avgDays: days.length ? Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10 : null };
  });
  const stopped = new Map<string, number>();
  for (const o of rows) { const st = nextStep(o, o.client.type); if (st !== "done") add(stopped, stageOf(st), 1); }
  return { total: rows.length, direct, steps, stopped };
}

/* ---------- Accounting ---------- */

const methodLabel = (i: { paidOutsideAt: Date | null; outsideMethod: string | null; paymentMethodType: string | null }) =>
  i.paidOutsideAt ? `Outside Stripe${i.outsideMethod ? ` (${i.outsideMethod})` : ""}` : i.paymentMethodType === "card" ? "Card" : i.paymentMethodType === "us_bank_account" ? "Bank transfer (ACH)" : i.paymentMethodType ?? "Other";

export type LedgerLine = { paidAt: Date; client: string; what: string; method: string; billedCents: number; discountCents: number; cardFeeCents: number; taxCents: number; refundedCents: number; receivedCents: number };

/** Everything received in the period, one line per payment, for the bookkeeper. */
export async function ledger(p: Period): Promise<LedgerLine[]> {
  const [invoices, batches] = await Promise.all([
    db.invoice.findMany({ where: { status: "paid", paidAt: inPeriod(p), kind: { not: "ACE_BATCH" } }, include: { client: true } }),
    db.aceBatch.findMany({ where: { paidAt: inPeriod(p) } }),
  ]);
  const out: LedgerLine[] = invoices.map((i) => ({
    paidAt: i.paidAt!, client: i.client ? i.client.companyName || i.client.name : "Unknown client",
    what: i.kind === "SUBSCRIPTION" ? "Monthly package" : i.kind === "ONBOARDING" ? "Onboarding fee" : "Other invoice",
    method: methodLabel(i), billedCents: i.subtotalCents, discountCents: i.discountCents, cardFeeCents: i.cardFeeCents, taxCents: i.taxCents,
    refundedCents: i.refundedCents, receivedCents: i.amountPaidCents - i.refundedCents,
  }));
  for (const b of batches) out.push({
    paidAt: b.paidAt!, client: "ACE", what: `ACE batch${b.note ? `: ${b.note}` : ""}`, method: b.paymentMethod ?? b.paidVia ?? "ACE",
    billedCents: b.totalCents, discountCents: 0, cardFeeCents: b.cardFeeCents, taxCents: 0, refundedCents: 0, receivedCents: b.totalCents + b.cardFeeCents,
  });
  return out.sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());
}

export async function accounting(p: Period) {
  const [rev, lines, billed] = await Promise.all([
    revenue(p),
    ledger(p),
    db.invoice.findMany({ where: { billedAt: inPeriod(p), status: { notIn: ["void", "draft"] }, kind: { not: "ACE_BATCH" } } }),
  ]);
  const methods = new Map<string, number>();
  for (const l of lines) add(methods, l.method, l.receivedCents);
  const tax = await db.invoice.findMany({ where: { status: "paid", paidAt: inPeriod(p), taxCents: { gt: 0 } }, include: { client: true } });
  const byState = new Map<string, number>();
  for (const i of tax) add(byState, i.client?.billingState || "State not set", i.taxCents);
  const byClient = new Map<string, number>();
  for (const l of lines) add(byClient, l.client, l.receivedCents);
  return {
    rev,
    methods: [...methods].map(([name, cents]) => ({ name, cents })).sort((a, b) => b.cents - a.cents),
    taxByState: [...byState].map(([name, cents]) => ({ name, cents })).sort((a, b) => a.name.localeCompare(b.name)),
    byClient: [...byClient].map(([name, cents]) => ({ name, cents })).sort((a, b) => b.cents - a.cents),
    billed: { count: billed.length, subtotalCents: billed.reduce((n, i) => n + i.subtotalCents, 0), discountCents: billed.reduce((n, i) => n + i.discountCents, 0), totalCents: billed.reduce((n, i) => n + i.totalCents, 0) },
    ledger: lines,
  };
}
