import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { parsePeriod } from "@/domain/periods";
import { agingBucket, classifyMrrMove } from "@/domain/finance";
import { ACCOUNTING, buildTables, toCsv, toPdf } from "@/reports/export";
import { receivables, mrrBridge, funnel, clientCounts } from "@/reports/more";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const as = (role: string) => (sessionRef.current = { user: { id: "u", email: "u@x.co", name: "U", role, totpEnabled: true }, twoFactorVerified: true });

const nov = parsePeriod("month", "2026-11", "America/New_York");
const year = parsePeriod("year", "2026", "America/New_York");
const now = new Date("2026-12-10T15:00:00Z");
const d = (s: string) => new Date(s);
let n = 0;
const inv = (clientId: string, o: Record<string, unknown> = {}) =>
  db.invoice.create({ data: { stripeInvoiceId: `in_${++n}`, clientId, status: "paid", kind: "SUBSCRIPTION", subtotalCents: 50000, totalCents: 50000, amountPaidCents: 50000, periodStart: d("2026-11-01T12:00:00Z"), periodEnd: d("2026-12-01T12:00:00Z"), billedAt: d("2026-11-05T12:00:00Z"), paidAt: d("2026-11-06T12:00:00Z"), ...o } as never });

beforeEach(async () => { await resetDb(); n = 0; as("OWNER"); });

describe("finance helpers", () => {
  it("buckets days late", () => {
    expect([-3, 0, 1, 7, 8, 30, 31, 60, 61].map(agingBucket)).toEqual(["current", "current", "d1_7", "d1_7", "d8_30", "d8_30", "d31_60", "d31_60", "d60p"]);
  });
  it("classifies MRR moves", () => {
    const s = { ended: false, paused: false };
    expect(classifyMrrMove(0, 100, s)).toBe("new");
    expect(classifyMrrMove(100, 150, s)).toBe("expansion");
    expect(classifyMrrMove(100, 50, s)).toBe("contraction");
    expect(classifyMrrMove(100, 100, s)).toBe("flat");
    expect(classifyMrrMove(100, 0, s)).toBe("unbilled");
    expect(classifyMrrMove(100, 0, { ended: false, paused: true })).toBe("paused");
    expect(classifyMrrMove(100, 0, { ended: true, paused: true })).toBe("cancelled");
  });
});

describe("receivables", () => {
  it("ages unpaid bills, skips clearing bank payments and paid ones", async () => {
    const c = await db.client.create({ data: { name: "Acme" } });
    await inv(c.id, { status: "open", amountPaidCents: 0, paidAt: null, dueAt: d("2026-11-30T12:00:00Z"), billedAt: d("2026-11-16T12:00:00Z") }); // 10 days late
    await inv(c.id, { status: "open", amountPaidCents: 0, paidAt: null, dueAt: d("2026-12-20T12:00:00Z") }); // not due
    await inv(c.id, { status: "open", amountPaidCents: 0, paidAt: null, processingSince: d("2026-12-08T12:00:00Z") });
    await inv(c.id);
    const r = await receivables(now);
    expect(r.lines).toHaveLength(2);
    expect(r.lines[0].daysLate).toBe(10);
    expect(r.totalCents).toBe(100000);
    expect(r.clearingCents).toBe(50000);
    expect(r.buckets.find((b) => b.key === "d8_30")).toMatchObject({ count: 1, cents: 50000 });
    const t = await buildTables("receivables", nov, now);
    expect(t[0].rows.at(-1)).toEqual(["Total owed", "2", "$1,000.00"]);
  });
});

describe("MRR bridge", () => {
  it("opening plus moves equals closing", async () => {
    const mk = (name: string, extra: Record<string, unknown> = {}) => db.client.create({ data: { name, ...extra } });
    const stay = await mk("Stay"), up = await mk("Up"), gone = await mk("Gone", { endedAt: d("2026-11-20T12:00:00Z") }), fresh = await mk("Fresh");
    const oct = { billedAt: d("2026-10-05T12:00:00Z") }, nv = { billedAt: d("2026-11-05T12:00:00Z") };
    await inv(stay.id, oct); await inv(stay.id, nv);
    await inv(up.id, oct); await inv(up.id, { ...nv, subtotalCents: 80000, totalCents: 80000 });
    await inv(gone.id, oct);
    await inv(fresh.id, nv);
    const b = await mrrBridge(nov, now);
    expect(b.openingCents).toBe(150000);
    expect(b.closingCents).toBe(180000);
    expect(b.moves.new).toEqual({ count: 1, cents: 50000 });
    expect(b.moves.expansion).toEqual({ count: 1, cents: 30000 });
    expect(b.moves.cancelled).toEqual({ count: 1, cents: -50000 });
    const sum = Object.values(b.moves).reduce((a, m) => a + m.cents, 0);
    expect(b.openingCents + sum).toBe(b.closingCents);
    const counts = await clientCounts(nov, now);
    expect(counts.ended).toBe(1);
  });
});

describe("onboarding funnel", () => {
  it("counts clients reaching each step", async () => {
    const a = await db.client.create({ data: { name: "A", type: "DIRECT" } });
    const b = await db.client.create({ data: { name: "B", type: "ACE" } });
    const created = d("2026-11-03T12:00:00Z");
    await db.onboarding.create({ data: { clientId: a.id, createdAt: created, packageId: null, details: { x: 1 }, signedAt: d("2026-11-05T12:00:00Z") } });
    await db.onboarding.create({ data: { clientId: b.id, createdAt: created } });
    const f = await funnel(nov);
    const step = (k: string) => f.steps.find((s) => s.key === k)!;
    expect(f.total).toBe(2);
    expect(step("signed")).toMatchObject({ count: 1, pct: 50, avgDays: 2 });
    expect(step("paid").pct).toBe(0);
    expect(f.stopped.get("details")).toBe(2);
  });
});

describe("accounting packs", () => {
  it("month-end totals and ledger; year-end months; CSV-safe", async () => {
    const c = await db.client.create({ data: { name: "Acme", billingState: "FL" } });
    await inv(c.id, { subtotalCents: 50000, taxCents: 3000, totalCents: 53000, amountPaidCents: 53000, paymentMethodType: "card" });
    for (const key of ["month-end", "year-end"] as const) {
      const t = await buildTables(key, key === "month-end" ? nov : year, now);
      expect(t[0].rows.find((r) => r[0] === "Total received")?.[1]).toBe("$530.00");
      expect(t[0].rows.find((r) => r[0].startsWith("Revenue before tax"))?.[1]).toBe("$500.00");
      const tax = t.find((x) => x.title.startsWith("Sales tax"))!;
      expect(tax.rows[0]).toEqual(["FL", "$30.00"]);
      expect(t.at(-1)!.rows).toHaveLength(1);
      expect(toCsv(t)).toContain("Every payment received");
      expect((await toPdf("T", "S", t)).length).toBeGreaterThan(1000);
    }
    const ye = await buildTables("year-end", year, now);
    const months = ye.find((x) => x.title.startsWith("Month by month"))!;
    expect(months.rows).toHaveLength(13);
    expect(months.rows.find((r) => r[0] === "November 2026")![8]).toBe("$530.00");
    expect(ACCOUNTING.map((a) => a.key)).toEqual(["month-end", "year-end"]);
  });
  it("'all' leaves out the accounting packs", async () => {
    const all = await buildTables("all", nov, now);
    expect(all.some((t) => t.title.startsWith("Month-end"))).toBe(false);
  });
});

describe("month-end Stripe fees", () => {
  it("subtracts Stripe fees, groups them by method and flags payments with no fee yet", async () => {
    const c = await db.client.create({ data: { name: "Acme" } });
    await inv(c.id, { paymentMethodType: "card", stripeFeeCents: 1650 });
    await inv(c.id, { paymentMethodType: "us_bank_account", stripeFeeCents: 400 });
    await inv(c.id, { paymentMethodType: "card" }); // fee not read yet
    await inv(c.id, { paymentMethodType: "outside", paidOutsideAt: d("2026-11-06T12:00:00Z") });
    const t = await buildTables("month-end", nov, now);
    const sum = t[0].rows;
    expect(sum.find((r) => r[0] === "Stripe processing fees")![1]).toBe("-$20.50");
    expect(sum.find((r) => r[0] === "Revenue after tax and Stripe fees")![1]).toBe("$1,979.50");
    expect(t[0].help!.join(" ")).toMatch(/1 payment in this time has no fee yet/);
    const by = t.find((x) => x.title.startsWith("Stripe processing fees"))!;
    expect(by.rows).toEqual([["Card", "$16.50"], ["Bank transfer (ACH)", "$4.00"], ["Total Stripe fees", "$20.50"]]);
    const ledger = t.at(-1)!;
    expect(ledger.columns.at(-1)).toBe("Stripe fee");
    expect(ledger.rows.map((r) => r.at(-1)).sort()).toEqual(["$0.00", "$16.50", "$4.00", "not read yet"].sort());
  });
});

describe("second batch of reports", () => {
  it("notice delivery counts statuses and finds clients with no invite", async () => {
    const a = await db.client.create({ data: { name: "A", email: "a@x.co" } });
    const b = await db.client.create({ data: { name: "B", email: "b@x.co" } });
    const mk = (cid: string) => db.onboarding.create({ data: { clientId: cid, createdAt: d("2026-11-03T12:00:00Z") } });
    await mk(a.id); await mk(b.id);
    await db.notification.create({ data: { key: "k1", kind: "onboarding-invite", clientId: a.id, status: "SENT", createdAt: d("2026-11-03T12:00:00Z"), sentAt: d("2026-11-03T12:00:00Z") } });
    await db.notification.create({ data: { key: "k2", kind: "onboarding-invite", clientId: b.id, status: "SKIPPED", error: "Client notices are off", createdAt: d("2026-11-03T12:00:00Z") } });
    const t = await buildTables("notices", nov, now);
    expect(t[0].rows[0].slice(0, 2)).toEqual(["Sent", "1"]);
    expect(t[0].rows[1].slice(0, 2)).toEqual(["Not sent (skipped)", "1"]);
    expect(t[2].rows[0][5]).toBe("Client notices are off");
    expect(t[3].rows).toEqual([["B", expect.any(String), "b@x.co"]]);
  });

  it("lifetime value and tenure, pauses, onboarding fees", async () => {
    const pkg = await db.package.create({ data: { name: "Growth", monthlyPriceCents: 50000, onboardingFeeCents: 25000 } as never });
    const a = await db.client.create({ data: { name: "Stays", packageId: pkg.id, startedAt: d("2026-06-01T12:00:00Z") } });
    const b = await db.client.create({ data: { name: "Leaves", packageId: pkg.id, startedAt: d("2026-06-01T12:00:00Z"), endedAt: d("2026-09-01T12:00:00Z") } });
    await inv(a.id, { subtotalCents: 50000, totalCents: 53000, amountPaidCents: 53000, taxCents: 3000, paidAt: d("2026-07-01T12:00:00Z") });
    await inv(b.id, { paidAt: d("2026-07-01T12:00:00Z") });
    const l = await buildTables("lifetime", nov, now);
    const g = l[0].rows.find((r) => r[0] === "Direct: Growth")!;
    expect(g.slice(1, 3)).toEqual(["2", "1"]);
    expect(g[5]).toBe("$500.00");
    expect(l[1].rows[0][0]).toMatch(/Stays|Leaves/);

    await db.client.update({ where: { id: a.id }, data: { pausedAt: d("2026-11-25T12:00:00Z"), pausedNote: "Seasonal" } });
    await db.auditLog.create({ data: { action: "client_paused", entity: "Client", entityId: a.id, at: d("2026-11-25T12:00:00Z") } });
    const p = await buildTables("pauses", nov, now);
    expect(p[0].rows[0].slice(0, 5)).toEqual(["Stays", expect.any(String), "15", "$500.00", "Seasonal"]);
    expect(p[1].rows[0]).toEqual(["Clients paused", "1"]);

    const c = await db.client.create({ data: { name: "Owes", packageId: pkg.id } });
    const w = await db.client.create({ data: { name: "Waived", packageId: pkg.id } });
    await db.onboarding.create({ data: { clientId: c.id, createdAt: d("2026-11-03T12:00:00Z"), onboardingFeeCents: 25000 } });
    await db.onboarding.create({ data: { clientId: w.id, createdAt: d("2026-11-04T12:00:00Z"), onboardingFeeCents: 0 } });
    await inv(a.id, { kind: "ONBOARDING", onboardingCents: 25000, subtotalCents: 25000, totalCents: 25000, amountPaidCents: 25000, paidAt: d("2026-11-08T12:00:00Z") });
    const f = await buildTables("onboarding-fees", nov, now);
    expect(f[0].rows.find((r) => r[0] === "Fees collected")![1]).toBe("$250.00");
    expect(f[0].rows.find((r) => r[0] === "Fees waived (list price)")![1]).toBe("$250.00");
    expect(f[1].rows[0].slice(0, 2)).toEqual(["Owes", "$250.00"]);
  });

  it("commission owed counts unpaid statements; forecast builds 12 months", async () => {
    const ex = await db.executive.create({ data: { name: "Jose" } });
    const c = await db.client.create({ data: { name: "Acme" } });
    const i = await inv(c.id);
    const e = (month: string, invoiceId: string, cents: number) => db.commissionEntry.create({ data: { executiveId: ex.id, clientId: c.id, invoiceId, kind: "EARNED", windowIndex: 1, baseCents: 50000, rateBp: 1000, amountCents: cents, occurredAt: d("2026-10-10T12:00:00Z"), month } });
    const j = await inv(c.id);
    await e("2026-10", i.id, 5000); await e("2026-11", j.id, 5000);
    await db.commissionStatement.create({ data: { executiveId: ex.id, month: "2026-10", status: "PAID" } });
    const t = await buildTables("commission-liability", nov, now);
    expect(t[0].rows[0]).toEqual(["Jose", "$50.00", "2026-11"]);
    expect(t[1].rows).toHaveLength(13);
  });

  it("MRR movement has its own report and retention no longer repeats it", async () => {
    const mv = await buildTables("mrr-movement", nov, now);
    expect(mv[0].title).toBe("Why monthly money (MRR) moved");
    const ret = await buildTables("retention", nov, now);
    expect(ret.some((t) => t.title.startsWith("Why monthly money"))).toBe(false);
  });
});
