import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { parsePeriod } from "@/domain/periods";
import { READING_GUIDE, REPORTS, REPORT_ABOUT, buildTables, toCsv, toPdf } from "@/reports/export";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const as = (role: string) => (sessionRef.current = { user: { id: "u", email: "u@x.co", name: "U", role, totpEnabled: true }, twoFactorVerified: true });

const nov = parsePeriod("month", "2026-11", "America/New_York");
beforeEach(async () => { await resetDb(); as("OWNER"); });

describe("CSV", () => {
  it("quotes cells and guards formula-looking text", () => {
    const csv = toCsv([{ title: "T", columns: ["Name", "Amount"], rows: [["Acme, \"Inc\"", "$1.00"], ["=HYPERLINK(1)", "-5x"], ["@x", "+1"]] }]);
    expect(csv).toBe('"T"\r\n"Name","Amount"\r\n"Acme, ""Inc""","$1.00"\r\n"\'=HYPERLINK(1)","\'-5x"\r\n"\'@x","\'+1"\r\n');
  });
});

describe("report tables", () => {
  it("every report builds a table with current and previous columns; 'all' builds them all", async () => {
    const c = await db.client.create({ data: { name: "Acme" } });
    await db.invoice.create({ data: { stripeInvoiceId: "in_1", clientId: c.id, status: "paid", kind: "SUBSCRIPTION", subtotalCents: 65000, totalCents: 65000, amountPaidCents: 65000, paidAt: new Date("2026-11-10T15:00:00Z"), periodStart: new Date("2026-11-05T12:00:00Z"), periodEnd: new Date("2026-12-05T12:00:00Z") } });
    const later = new Date("2027-02-01T12:00:00Z");
    for (const r of REPORTS) {
      const t = await buildTables(r.key, nov, later);
      expect(t.length).toBeGreaterThan(0);
    }
    const rev = (await buildTables("revenue", nov, later))[0];
    expect(rev.columns).toEqual(["Revenue", "November 2026", "October 2026", "Change"]);
    expect(rev.rows[0]).toEqual(["Monthly packages", "$650.00", "$0.00", "new"]);
    expect((await buildTables("all", nov)).length).toBeGreaterThanOrEqual(REPORTS.length);
  });

  it("marks the period still in progress, labels missing packages, and trends MRR by month even for a year", async () => {
    const midNov = new Date("2026-11-20T15:00:00Z");
    expect((await buildTables("revenue", nov, midNov))[0].columns[1]).toBe("November 2026 (so far)");
    const c = await db.client.create({ data: { name: "Acme" } });
    await db.invoice.create({ data: { stripeInvoiceId: "in_1", clientId: c.id, status: "paid", kind: "SUBSCRIPTION", subtotalCents: 65000, totalCents: 65000, amountPaidCents: 65000, paidAt: new Date("2026-11-10T15:00:00Z"), billedAt: new Date("2026-11-05T12:00:00Z"), periodStart: new Date("2026-11-05T12:00:00Z"), periodEnd: new Date("2026-12-05T12:00:00Z") } });
    expect((await buildTables("revenue", nov, midNov))[1].rows[0][0]).toBe("Package not set");
    const year = parsePeriod("year", "2026", "America/New_York");
    const trend = (await buildTables("active-mrr", year, midNov))[0];
    expect(trend.rows.map((r) => r[0])).toEqual([
      "December 2025", "January 2026", "February 2026", "March 2026", "April 2026", "May 2026", "June 2026",
      "July 2026", "August 2026", "September 2026", "October 2026", "November 2026 (so far)",
    ]);
    expect(trend.rows.at(-1)).toEqual(["November 2026 (so far)", "1", "$650.00"]);
  });

  it("builds a PDF", async () => {
    const bytes = await toPdf("Book Clarity report", "November 2026", await buildTables("all", nov));
    expect(Buffer.from(bytes.slice(0, 4)).toString()).toBe("%PDF");
  });
});

describe("export route", () => {
  it("Admins get 403 and Owners get the file", async () => {
    const { GET } = await import("@/app/api/reports/[report]/route");
    const req = (q: string) => new Request(`https://p/api/reports/revenue?${q}`);
    as("ADMIN");
    expect((await GET(req("period=month&key=2026-11&format=csv"), { params: Promise.resolve({ report: "revenue" }) })).status).toBe(403);
    as("OWNER");
    const ok = await GET(req("period=month&key=2026-11&format=csv"), { params: Promise.resolve({ report: "revenue" }) });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toMatch(/text\/csv/);
    expect(ok.headers.get("content-disposition")).toMatch(/book-clarity-revenue-2026-11\.csv/);
    const pdf = await GET(req("period=month&key=2026-11&format=pdf"), { params: Promise.resolve({ report: "revenue" }) });
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect((await GET(req("period=month&key=nope&format=csv"), { params: Promise.resolve({ report: "revenue" }) })).status).toBe(400);
    expect((await GET(req("period=month&key=2026-11&format=csv"), { params: Promise.resolve({ report: "secret" }) })).status).toBe(404);
  });

  it("discounts report: Stripe discounts and below-list prices are shown and added into one total", async () => {
    const ess = await db.package.create({ data: { name: "Essentials", monthlyPriceCents: 35000, onboardingFeeCents: 0 } });
    const a = await db.client.create({ data: { name: "Coupon Co", packageId: ess.id } });
    const b = await db.client.create({ data: { name: "Low Co", packageId: ess.id } });
    const paid = (id: string, clientId: string, o: Record<string, unknown>) => db.invoice.create({ data: { stripeInvoiceId: id, clientId, status: "paid", kind: "SUBSCRIPTION", periodStart: new Date("2026-11-05T12:00:00Z"), periodEnd: new Date("2026-12-05T12:00:00Z"), paidAt: new Date("2026-11-10T15:00:00Z"), ...o } as never });
    await paid("in_c", a.id, { subtotalCents: 35000, discountCents: 5000, totalCents: 30000, amountPaidCents: 30000 });
    await paid("in_l", b.id, { subtotalCents: 20000, totalCents: 20000, amountPaidCents: 20000 });
    // Last month the same client paid list price, and another client paid less.
    const oct = (id: string, clientId: string, o: Record<string, unknown>) => paid(id, clientId, { paidAt: new Date("2026-10-10T15:00:00Z"), ...o });
    await oct("in_o1", b.id, { subtotalCents: 35000, totalCents: 35000, amountPaidCents: 35000 });
    const c = await db.client.create({ data: { name: "Was Low Co", packageId: ess.id } });
    await oct("in_o2", c.id, { subtotalCents: 30000, totalCents: 30000, amountPaidCents: 30000 });
    const t = await buildTables("discounts", nov, new Date("2027-02-01T12:00:00Z"));
    expect(t[0].rows.map((r) => [r[0], r[1], r[2]])).toEqual([["Stripe coupons", "$50.00", "$0.00"], ["Lower price than list (no coupon)", "$150.00", "$50.00"], ["Total discounts", "$200.00", "$50.00"]]);
    const below = t.find((x) => x.title.startsWith("Lower price than list"))!;
    expect(below.columns).toEqual(["Client", "Package", "Paid on", "List price", "Paid, November 2026", "Below list, November 2026", "Below list, October 2026", "Change"]);
    expect(below.rows).toEqual([
      ["Low Co", "Essentials", "Nov 10", "$350.00", "$200.00", "$150.00", "$0.00", "+$150.00"],
      ["Was Low Co", "Essentials", "-", "$350.00", "-", "$0.00", "$50.00", "-$50.00"],
      ["Total", "", "", "", "", "$150.00", "$50.00", "+$100.00"],
    ]);
  });

  it("every table in every report explains itself in plain words, and the guide and per-report lines exist", async () => {
    const c = await db.client.create({ data: { name: "Acme" } });
    await db.invoice.create({ data: { stripeInvoiceId: "in_h", clientId: c.id, status: "paid", kind: "SUBSCRIPTION", subtotalCents: 65000, totalCents: 65000, amountPaidCents: 65000, paidAt: new Date("2026-11-10T15:00:00Z"), periodStart: new Date("2026-11-05T12:00:00Z"), periodEnd: new Date("2026-12-05T12:00:00Z") } });
    for (const r of REPORTS) {
      const tables = await buildTables(r.key, nov, new Date("2027-02-01T12:00:00Z"));
      expect(tables.length).toBeGreaterThan(0);
      for (const t of tables) expect(t.help?.length, `${r.key}: ${t.title}`).toBeGreaterThan(0);
      expect(REPORT_ABOUT[r.key], r.key).toBeTruthy();
    }
    expect(READING_GUIDE.join(" ")).toMatch(/bank payment \(ACH\)/);
    const pdf = await toPdf("T", "November 2026", await buildTables("discounts", nov, new Date("2027-02-01T12:00:00Z")), READING_GUIDE);
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
  });
});

describe("mrrTrend", () => {
  it("flags the month that is still running as unfinished", async () => {
    const { mrrTrend } = await import("@/reports/export");
    const { periodOf } = await import("@/domain/periods");
    const now = new Date("2026-12-02T12:00:00Z");
    const rows = await mrrTrend(periodOf("month", now, "America/New_York"), now);
    expect(rows).toHaveLength(12);
    expect(rows[11].partial).toBe(true);
    expect(rows.slice(0, 11).every((r) => !r.partial)).toBe(true);
  });

  it("shows the running month as everyone active right now, with today's monthly money; paused and ended clients are left out", async () => {
    const { mrrTrend } = await import("@/reports/export");
    const { periodOf } = await import("@/domain/periods");
    const { db } = await import("@/lib/db");
    const now = new Date("2026-12-02T12:00:00Z");
    const mk = (name: string, status: "CURRENT" | "PAST_DUE" | "PAUSED" | "ENDED" | "PREPAID_ACE", sub: string | null, extra = {}) =>
      db.client.create({ data: { name, status, stripeSubscriptionId: sub, ...extra } });
    const a = await mk("A", "CURRENT", "sub_a");
    await mk("B", "PAST_DUE", "sub_b");
    await mk("C", "PAUSED", "sub_c");
    await mk("D", "ENDED", "sub_d");
    await mk("E", "PREPAID_ACE", null);
    await db.client.create({ data: { name: "F", status: "CURRENT", stripeSubscriptionId: "sub_f", pausedAt: now } });
    await db.invoice.create({ data: { stripeInvoiceId: "in_a", clientId: a.id, stripeSubscriptionId: "sub_a", status: "paid", kind: "SUBSCRIPTION", subtotalCents: 50000, discountCents: 10000, totalCents: 40000, billedAt: new Date("2026-11-05T12:00:00Z"), periodStart: new Date("2026-11-05T12:00:00Z"), periodEnd: new Date("2026-12-05T12:00:00Z") } });
    const live = async () => [
      { subscriptionId: "sub_a", packageMonthlyCents: 50000, hasDiscount: true },
      { subscriptionId: "sub_b", packageMonthlyCents: 35000, hasDiscount: false },
      { subscriptionId: "sub_c", packageMonthlyCents: 99000, hasDiscount: false },
      { subscriptionId: "sub_d", packageMonthlyCents: 99000, hasDiscount: false },
      { subscriptionId: "sub_f", packageMonthlyCents: 99000, hasDiscount: false },
    ];
    const rows = await mrrTrend(periodOf("month", now, "America/New_York"), now, live);
    const last = rows[11];
    expect(last).toMatchObject({ live: true, active: 3, mrrCents: 40000 + 35000 });
    expect(last.label).toContain("right now");
    expect(rows.slice(0, 11).every((r) => !r.live)).toBe(true);
  });

  it("falls back to billed-so-far if the live data can't be loaded", async () => {
    const { mrrTrend } = await import("@/reports/export");
    const { periodOf } = await import("@/domain/periods");
    const now = new Date("2026-12-02T12:00:00Z");
    const rows = await mrrTrend(periodOf("month", now, "America/New_York"), now, async () => { throw new Error("Stripe down"); });
    expect(rows[11]).toMatchObject({ live: false, partial: true });
  });
});
