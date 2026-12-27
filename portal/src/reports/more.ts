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
    const days = reached.filter(() => s.key !== "details" && s.key !== "started").map((o) => (at(o, s.key)!.getTime() - o.createdAt.getTime()) / DAY);
    return { key: s.key, label: s.label, count: reached.length, pct: pctOf(reached.length, base), avgDays: days.length ? Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10 : null };
  });
  const stopped = new Map<string, number>();
  for (const o of rows) { const st = nextStep(o, o.client.type); if (st !== "done") add(stopped, stageOf(st), 1); }
  return { total: rows.length, direct, steps, stopped };
}

/* ---------- Accounting ---------- */

const methodLabel = (i: { paidOutsideAt: Date | null; outsideMethod: string | null; paymentMethodType: string | null }) =>
  i.paidOutsideAt ? `Outside Stripe${i.outsideMethod ? ` (${i.outsideMethod})` : ""}` : i.paymentMethodType === "card" ? "Card" : i.paymentMethodType === "us_bank_account" ? "Bank transfer (ACH)" : i.paymentMethodType ?? "Other";

export type LedgerLine = { paidAt: Date; client: string; what: string; method: string; billedCents: number; discountCents: number; cardFeeCents: number; taxCents: number; refundedCents: number; receivedCents: number;
  /** What Stripe charged us to process it; null when not read from Stripe yet; 0 for payments that never went through Stripe. */
  stripeFeeCents: number | null };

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
    refundedCents: i.refundedCents + i.disputeLostCents, receivedCents: i.amountPaidCents - i.refundedCents - i.disputeLostCents,
    stripeFeeCents: i.paidOutsideAt || i.paymentMethodType === "outside" ? 0 : i.stripeFeeCents,
  }));
  for (const b of batches) out.push({
    paidAt: b.paidAt!, client: "ACE", what: `ACE batch${b.note ? `: ${b.note}` : ""}`, method: b.paymentMethod ?? b.paidVia ?? "ACE",
    billedCents: b.totalCents, discountCents: 0, cardFeeCents: b.cardFeeCents, taxCents: 0, refundedCents: 0, receivedCents: b.totalCents + b.cardFeeCents,
    stripeFeeCents: b.paidVia === "STRIPE" ? b.stripeFeeCents : 0,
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
    stripeFees: {
      cents: lines.reduce((n, l) => n + (l.stripeFeeCents ?? 0), 0),
      /** Stripe payments whose fee has not been read yet. */
      missing: lines.filter((l) => l.stripeFeeCents === null).length,
      byMethod: [...lines.reduce((m, l) => (l.stripeFeeCents ? add(m, l.method, l.stripeFeeCents) : m), new Map<string, number>())].map(([name, cents]) => ({ name, cents })).sort((a, b) => b.cents - a.cents),
    },
    billed: { count: billed.length, subtotalCents: billed.reduce((n, i) => n + i.subtotalCents, 0), discountCents: billed.reduce((n, i) => n + i.discountCents, 0), totalCents: billed.reduce((n, i) => n + i.totalCents, 0) },
    ledger: lines,
  };
}

/* ---------- Notice delivery ---------- */

export async function noticeDelivery(p: Period) {
  const [notes, onboardings] = await Promise.all([
    db.notification.findMany({ where: { createdAt: inPeriod(p) }, orderBy: { createdAt: "desc" } }),
    db.onboarding.findMany({ where: { createdAt: inPeriod(p) }, include: { client: true } }),
  ]);
  const byKind = new Map<string, { sent: number; skipped: number; failed: number; pending: number }>();
  for (const n of notes) {
    const r = byKind.get(n.kind) ?? { sent: 0, skipped: 0, failed: 0, pending: 0 };
    if (n.status === "SENT") r.sent++; else if (n.status === "SKIPPED") r.skipped++; else if (n.status === "FAILED") r.failed++; else r.pending++;
    byKind.set(n.kind, r);
  }
  const totals = { sent: 0, skipped: 0, failed: 0, pending: 0 };
  for (const r of byKind.values()) { totals.sent += r.sent; totals.skipped += r.skipped; totals.failed += r.failed; totals.pending += r.pending; }
  const problems = notes.filter((n) => n.status === "FAILED" || n.status === "SKIPPED");
  const clients = await db.client.findMany({ where: { id: { in: [...new Set(problems.flatMap((n) => (n.clientId ? [n.clientId] : [])))] } } });
  const nameOf = new Map(clients.map((c) => [c.id, c.companyName || c.name]));
  const invites = await db.notification.findMany({ where: { kind: "onboarding-invite", status: "SENT", clientId: { in: onboardings.map((o) => o.clientId) } }, select: { clientId: true } });
  const invited = new Set(invites.map((i) => i.clientId));
  return {
    byKind: [...byKind].map(([kind, v]) => ({ kind, ...v })).sort((a, b) => a.kind.localeCompare(b.kind)),
    totals,
    problems: problems.map((n) => ({ at: n.createdAt, kind: n.kind, client: n.clientId ? nameOf.get(n.clientId) ?? "Unknown client" : "-", status: n.status, why: n.error ?? "", to: n.to ?? "" })),
    noInvite: onboardings.filter((o) => !invited.has(o.clientId)).map((o) => ({ client: o.client.companyName || o.client.name, startedAt: o.createdAt, email: o.client.email ?? "" })),
  };
}

/* ---------- Client lifetime value and tenure ---------- */

const MONTH_MS = 30.44 * DAY;

export async function lifetime(now: Date) {
  const [starts, invoices, clients] = await Promise.all([
    clientStarts(),
    db.invoice.findMany({ where: { status: "paid", kind: { not: "ACE_BATCH" }, clientId: { not: null } }, select: { clientId: true, amountPaidCents: true, refundedCents: true, disputeLostCents: true, taxCents: true } }),
    db.client.findMany({ select: { id: true, companyName: true, name: true } }),
  ]);
  const paid = new Map<string, number>();
  for (const i of invoices) add(paid, i.clientId!, i.amountPaidCents - i.refundedCents - i.disputeLostCents - i.taxCents);
  const nameOf = new Map(clients.map((c) => [c.id, c.companyName || c.name]));
  const rows = starts.map((c) => {
    const end = c.endedAt ?? now;
    const months = Math.max(0, (end.getTime() - c.date.getTime()) / MONTH_MS);
    return { id: c.id, name: nameOf.get(c.id) ?? c.name, group: `${c.type === "ACE" ? "ACE" : "Direct"}: ${c.packageName}`, active: !c.endedAt, months, paidCents: paid.get(c.id) ?? 0 };
  });
  const summarize = (list: typeof rows) => {
    const left = list.filter((r) => !r.active);
    const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    const totalMonths = list.reduce((n, r) => n + r.months, 0);
    return {
      clients: list.length,
      active: list.length - left.length,
      avgTenure: avg(list.map((r) => r.months)),
      avgTenureLeft: avg(left.map((r) => r.months)),
      avgPaidCents: avg(list.map((r) => r.paidCents)),
      perMonthCents: totalMonths > 0 ? list.reduce((n, r) => n + r.paidCents, 0) / totalMonths : null,
    };
  };
  const groups = [...new Set(rows.map((r) => r.group))].sort().map((g) => ({ group: g, ...summarize(rows.filter((r) => r.group === g)) }));
  return { all: summarize(rows), groups, top: [...rows].sort((a, b) => b.paidCents - a.paidCents).slice(0, 15) };
}

/* ---------- Pauses ---------- */

export async function pauses(p: Period, now: Date) {
  const [paused, logs] = await Promise.all([
    db.client.findMany({ where: { pausedAt: { not: null }, endedAt: null }, include: { package: true }, orderBy: { pausedAt: "asc" } }),
    db.auditLog.findMany({ where: { action: { in: ["client_paused", "client_unpaused"] }, at: inPeriod(p) } }),
  ]);
  const last = await db.invoice.findMany({ where: { clientId: { in: paused.map((c) => c.id) }, kind: "SUBSCRIPTION", status: { notIn: ["void", "draft"] } }, orderBy: { billedAt: "desc" } });
  const lines = paused.map((c) => {
    const inv = last.find((i) => i.clientId === c.id);
    const mrr = inv ? inv.subtotalCents - inv.discountCents - inv.cardFeeCents - inv.onboardingCents : c.package?.monthlyPriceCents ?? 0;
    return { name: c.companyName || c.name, since: c.pausedAt!, days: Math.floor((now.getTime() - c.pausedAt!.getTime()) / DAY), note: c.pausedNote ?? "", mrrCents: mrr };
  });
  return {
    lines,
    mrrOnHoldCents: lines.reduce((n, l) => n + l.mrrCents, 0),
    avgDays: lines.length ? Math.round(lines.reduce((n, l) => n + l.days, 0) / lines.length) : null,
    pausedInPeriod: logs.filter((l) => l.action === "client_paused").length,
    resumedInPeriod: logs.filter((l) => l.action === "client_unpaused").length,
  };
}

/* ---------- Onboarding fees ---------- */

export async function onboardingFees(p: Period, now: Date) {
  const [paidInvoices, started, open] = await Promise.all([
    db.invoice.findMany({ where: { status: "paid", paidAt: inPeriod(p), onboardingCents: { gt: 0 } }, include: { client: true } }),
    db.onboarding.findMany({ where: { createdAt: inPeriod(p), client: { type: "DIRECT" } }, include: { client: { include: { package: true } } } }),
    db.onboarding.findMany({ where: { client: { type: "DIRECT", endedAt: null }, feePaidAt: null, onboardingFeeCents: { gt: 0 } }, include: { client: true } }),
  ]);
  const waived = started.filter((o) => o.onboardingFeeCents === 0);
  return {
    collectedCents: paidInvoices.reduce((n, i) => n + i.onboardingCents, 0),
    collectedCount: paidInvoices.length,
    collected: paidInvoices.map((i) => ({ client: i.client ? i.client.companyName || i.client.name : "Unknown client", paidAt: i.paidAt!, cents: i.onboardingCents })),
    waivedCount: waived.length,
    waivedCents: waived.reduce((n, o) => n + (o.client.package?.onboardingFeeCents ?? 0), 0),
    waived: waived.map((o) => ({ client: o.client.companyName || o.client.name, startedAt: o.createdAt, listCents: o.client.package?.onboardingFeeCents ?? null })),
    outstanding: open.map((o) => ({
      client: o.client.companyName || o.client.name, cents: o.onboardingFeeCents ?? 0, startedAt: o.createdAt, days: Math.floor((now.getTime() - o.createdAt.getTime()) / DAY),
      state: o.feeSubmittedAt ? "payment clearing" : o.feeInvoiceId ? "invoice emailed, unpaid" : "not paid yet",
    })).sort((a, b) => b.days - a.days),
  };
}

/* ---------- Commission liability and forecast ---------- */

export async function commissionLiability(p: Period, now: Date) {
  const { monthlyBreakdown, addMonths } = await import("@/commissions/breakdown");
  const [entries, statements, execs] = await Promise.all([db.commissionEntry.findMany(), db.commissionStatement.findMany({ where: { status: "PAID" } }), db.executive.findMany()]);
  const paid = new Set(statements.map((s) => `${s.executiveId}:${s.month}`));
  const names = new Map(execs.map((e) => [e.id, e.name]));
  const owed = new Map<string, { cents: number; oldest: string }>();
  for (const e of entries) {
    if (paid.has(`${e.executiveId}:${e.month}`)) continue;
    const r = owed.get(e.executiveId) ?? { cents: 0, oldest: e.month };
    r.cents += e.amountCents;
    if (e.month < r.oldest) r.oldest = e.month;
    owed.set(e.executiveId, r);
  }
  const owedRows = [...owed].map(([id, v]) => ({ name: names.get(id) ?? "Unknown", ...v })).filter((r) => r.cents !== 0).sort((a, b) => a.name.localeCompare(b.name));
  const cur = periodOf("month", now, p.tz).key;
  const breakdown = await monthlyBreakdown(cur, now);
  const rows = breakdown.flatMap((b) => b.groups.flatMap((g) => g.rows.map((r) => ({ exec: b.executiveName, cents: r.commissionCents, finalMonth: r.finalMonth, expected: r.expected }))));
  const months = Array.from({ length: 12 }, (_, k) => addMonths(cur, k));
  const forecast = months.map((m, k) => {
    const live = rows.filter((r) => r.finalMonth && r.finalMonth >= m);
    const sum = (l: typeof live) => l.reduce((n, r) => n + r.cents, 0);
    return { month: m, cents: sum(live), earnedSoFarCents: k === 0 ? sum(live.filter((r) => !r.expected)) : 0 };
  });
  return { owedRows, owedCents: owedRows.reduce((n, r) => n + r.cents, 0), forecast, forecastCents: forecast.reduce((n, f) => n + f.cents, 0) };
}
