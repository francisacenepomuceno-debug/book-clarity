import { vi } from "vitest";
vi.mock("server-only", () => ({}));
import { describe, expect, it } from "vitest";
import { GROUP_DESCRIPTIONS, buildBiweekly, planOf, type LiveLine, type AceLine } from "@/reports/biweekly";
import { biweeklyReportPdf } from "@/reports/biweeklyPdf";

const live = (o: Partial<LiveLine> & { subscriptionId: string }): LiveLine => ({
  name: "Client", companyName: "Co", status: "CURRENT", packageName: "Essentials", packageMonthlyCents: 35000, nextChargeDate: new Date("2027-01-01T12:00:00Z"), clientType: "DIRECT", pastDueSince: null, ...o,
});
const x = { lastPaid: new Map([["s1", new Date("2026-12-01T12:00:00Z")]]), onboarding: new Map([["s3", { signed: true, feePaid: false }]]), outside: new Map([["s2", "Zelle"]]) };
const ace: AceLine[] = [{ name: "Ace One", company: "Ace Co", plan: "Essentials", monthlyCents: 35000, endsAt: new Date("2027-02-25T12:00:00Z"), note: "" }];
const rows = [
  live({ subscriptionId: "s1", name: "Bea" }),
  live({ subscriptionId: "s2", name: "Al", packageName: "Growth", packageMonthlyCents: 65000, status: "PAST_DUE", pastDueSince: new Date("2026-12-10T12:00:00Z") }),
  live({ subscriptionId: "s3", name: "Cy", status: "ONBOARDING", packageName: "Big Custom Deal", packageMonthlyCents: 150000 }),
  live({ subscriptionId: "s4", name: "Di", status: "PAUSED", packageMonthlyCents: 95000, packageName: "Enterprise" }),
  live({ subscriptionId: "s5", name: "Ace Direct", clientType: "ACE" }),
];

describe("bi-weekly report", () => {
  const r = buildBiweekly(rows, ace, x, new Date("2026-12-28T12:00:00Z"));
  it("groups clients and adds up the revenue", () => {
    expect(r.active.map((a) => a.client)).toEqual(["Al", "Bea"]);
    expect(r.pending.map((a) => a.client)).toEqual(["Cy"]);
    expect(r.paused.map((a) => a.client)).toEqual(["Di"]);
    expect(r.totals).toEqual({ activeCents: 100000, pendingCents: 150000, aceCents: 35000, totalCents: 285000 });
  });
  it("fills the notes and last payment", () => {
    expect(r.active[0]!.notes).toContain("Past due since");
    expect(r.active[0]!.notes).toContain("Pays outside Stripe (Zelle)");
    expect(r.active[1]!.lastPaid).toEqual(new Date("2026-12-01T12:00:00Z"));
    expect(r.pending[0]!.notes).toBe("Agreement signed. Onboarding fee not paid");
  });
  it("counts packages, with anything unnamed as Custom", () => {
    const t = (clients: number, cents: number) => ({ clients, cents });
    expect(r.packages).toEqual([
      { name: "Essentials", active: t(1, 35000), pending: t(0, 0), ace: t(1, 35000), clients: 2, cents: 70000 },
      { name: "Growth", active: t(1, 65000), pending: t(0, 0), ace: t(0, 0), clients: 1, cents: 65000 },
      { name: "Custom", active: t(0, 0), pending: t(1, 150000), ace: t(0, 0), clients: 1, cents: 150000 },
    ]);
    expect(planOf("Enterprise Plus")).toBe("Enterprise");
  });
  it("describes the three groups", () => {
    expect(GROUP_DESCRIPTIONS.map((g) => g.label)).toEqual(["Active clients (paying now)", "Pending clients (not paying yet)", "ACE clients (not paying monthly yet)"]);
  });
  it("makes a PDF", async () => {
    const pdf = await biweeklyReportPdf(r);
    expect(Buffer.from(pdf.bytes).subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.filename).toBe("book-clarity-biweekly-report-2026-12-28.pdf");
  });
  it("makes a PDF with nothing in it", async () => {
    const pdf = await biweeklyReportPdf(buildBiweekly([], [], { lastPaid: new Map(), onboarding: new Map(), outside: new Map() }));
    expect(pdf.bytes.length).toBeGreaterThan(500);
  });
});

describe("cancellations and the January forecast", () => {
  const now = new Date("2026-12-28T12:00:00Z");
  const jan = (d: number) => new Date(`2027-01-${String(d).padStart(2, "0")}T12:00:00Z`);
  const acePeople: AceLine[] = [
    { name: "Ace Stay", company: "Stay Co", plan: "Essentials", monthlyCents: 35000, endsAt: jan(10), note: "", decision: "CONTINUING" },
    { name: "Ace Maybe", company: "", plan: "Growth", monthlyCents: 65000, endsAt: jan(20), note: "", decision: null },
    { name: "Ace Later", company: "", plan: "Essentials", monthlyCents: 35000, endsAt: new Date("2027-03-01T12:00:00Z"), note: "", decision: null },
    { name: "Ace Gone", company: "Gone Co", plan: "Essentials", monthlyCents: 35000, endsAt: jan(5), note: "Chose not to continue after ACE", decision: "ENDING", requestedAt: new Date("2026-12-11T15:00:00Z") },
  ];
  const direct = [
    live({ subscriptionId: "a", name: "Pays", nextChargeDate: jan(5) }),
    live({ subscriptionId: "b", name: "Leaves", nextChargeDate: jan(8) }),
    live({ subscriptionId: "c", name: "Late", status: "PAST_DUE", nextChargeDate: jan(12), packageMonthlyCents: 65000 }),
    live({ subscriptionId: "d", name: "New", status: "ONBOARDING", packageMonthlyCents: 95000 }),
    live({ subscriptionId: "e", name: "Paused", status: "PAUSED" }),
  ];
  const x2 = {
    lastPaid: new Map<string, Date>(), onboarding: new Map(), outside: new Map(),
    cancelAt: new Map([["b", new Date("2027-01-08T12:00:00Z")]]),
    cancelled: [{ client: "Gone Already", business: "GA", plan: "Growth", monthlyCents: 65000, kind: "Cancelled" as const, date: new Date("2026-12-20T12:00:00Z"), requestedAt: new Date("2026-12-04T15:00:00Z"), reason: "Price" }],
  };
  const r = buildBiweekly(direct, acePeople, x2, now);

  it("lists direct cancellations and ACE clients who will not continue", () => {
    expect(r.cancelled.map((c) => `${c.client}:${c.kind}`)).toEqual(["Gone Already:Cancelled", "Ace Gone:ACE: not continuing"]);
    expect(r.cancelled.map((c) => c.requestedAt?.toISOString().slice(0, 10))).toEqual(["2026-12-04", "2026-12-11"]);
    expect(r.ace.map((a) => a.name)).toEqual(["Ace Later", "Ace Maybe", "Ace Stay"]);
    expect(r.totals.aceCents).toBe(135000);
  });
  it("forecasts January: expected, possible and not billing", () => {
    expect(r.forecast.monthLabel).toContain("January");
    const by = Object.fromEntries(r.forecast.rows.map((f) => [f.client, f.basis]));
    expect(by).toEqual({ "Ace Stay": "ACE continuing", Pays: "Active", Late: "Past due", "Ace Maybe": "ACE undecided", New: "Pending start" });
    expect(r.forecast.confirmedCents).toBe(35000 + 35000);
    expect(r.forecast.possibleCents).toBe(65000 + 65000 + 95000);
    expect(r.forecast.bestCaseCents).toBe(70000 + 225000);
    // "Leaves" ends on its bill date and Ace Gone ends in January: neither bills.
    expect(r.forecast.lostCount).toBe(2);
    expect(r.forecast.lostCents).toBe(35000 + 35000);
    expect(r.forecast.rows.find((f) => f.client === "Pays")!.billDate!.toISOString().slice(0, 10)).toBe("2027-01-05");
  });
  it("makes a PDF with the new sections", async () => {
    const pdf = await biweeklyReportPdf(r);
    expect(Buffer.from(pdf.bytes).subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("scheduled price changes", () => {
  const now = new Date("2026-12-28T12:00:00Z");
  const big = live({ subscriptionId: "z", name: "Sizemore Group", companyName: "Sizemore Group", packageName: "Custom Plan", packageMonthlyCents: 450000, nextChargeDate: new Date("2027-01-06T12:00:00Z") });
  const other = live({ subscriptionId: "y", name: "Steady", nextChargeDate: new Date("2027-01-06T12:00:00Z") });
  const r = buildBiweekly([big, other], [], {
    lastPaid: new Map(), onboarding: new Map(), outside: new Map(),
    priceChanges: new Map([["z", [{ at: new Date("2026-12-12T00:00:00Z"), cents: 450000 }, { at: new Date("2027-01-06T05:00:00Z"), cents: 440000 }]]]),
  }, now);
  it("shows the change in the active notes but keeps today's rate", () => {
    const row = r.active.find((a) => a.client === "Sizemore Group")!;
    expect(row.monthlyCents).toBe(450000);
    expect(row.notes).toContain("Price changes to $4,400.00 on");
    expect(r.active.find((a) => a.client === "Steady")!.notes).toBe("");
    expect(r.totals.activeCents).toBe(450000 + 35000);
  });
  it("uses the new price in the forecast", () => {
    const f = r.forecast.rows.find((x) => x.client === "Sizemore Group")!;
    expect(f.monthlyCents).toBe(440000);
    expect(f.priceNote).toBe("$4,500.00 to $4,400.00");
    expect(r.forecast.confirmedCents).toBe(440000 + 35000);
    expect(r.forecast.changeCents).toBe(-10000);
  });
  it("keeps the old price when the change starts after the bill date", () => {
    const later = buildBiweekly([big], [], { lastPaid: new Map(), onboarding: new Map(), outside: new Map(), priceChanges: new Map([["z", [{ at: new Date("2027-02-06T05:00:00Z"), cents: 440000 }]]]) }, now);
    expect(later.forecast.rows[0]!.monthlyCents).toBe(450000);
    expect(later.forecast.rows[0]!.priceNote).toBeUndefined();
  });
});

describe("week by week forecast", () => {
  const now = new Date("2026-12-28T12:00:00Z");
  const at = (m: string, d: number) => new Date(`${m}-${String(d).padStart(2, "0")}T17:00:00Z`);
  const rows = [
    live({ subscriptionId: "a", name: "A", nextChargeDate: at("2027-01", 2), packageMonthlyCents: 10000 }),
    live({ subscriptionId: "b", name: "B", nextChargeDate: at("2027-01", 6), packageMonthlyCents: 20000 }),
    live({ subscriptionId: "c", name: "C", nextChargeDate: at("2027-01", 6), packageMonthlyCents: 30000 }),
    live({ subscriptionId: "d", name: "D", nextChargeDate: at("2027-01", 31), packageMonthlyCents: 40000 }),
    live({ subscriptionId: "e", name: "E", status: "PAST_DUE", nextChargeDate: at("2027-01", 20), packageMonthlyCents: 50000 }),
    live({ subscriptionId: "f", name: "F", status: "ONBOARDING", packageMonthlyCents: 60000 }),
  ];
  const r = buildBiweekly(rows, [], { lastPaid: new Map(), onboarding: new Map(), outside: new Map() }, now);
  const sum = (w: { bestCents: number }[]) => w.reduce((n, x) => n + x.bestCents, 0);

  it("splits January into Monday to Sunday weeks", () => {
    // Jan 1, 2027 is a Friday: weeks are Jan 1-3, 4-10, 11-17, 18-24, 25-31.
    expect(r.forecast.weeks.map((w) => w.label)).toEqual(["Jan 1-3", "Jan 4-10", "Jan 11-17", "Jan 18-24", "Jan 25-31"]);
    const by = Object.fromEntries(r.forecast.weeks.map((w) => [w.label, w]));
    expect(by["Jan 1-3"]).toMatchObject({ clients: 1, expectedCents: 10000 });
    expect(by["Jan 4-10"]).toMatchObject({ clients: 2, expectedCents: 50000 });
    expect(by["Jan 18-24"]).toMatchObject({ clients: 1, expectedCents: 0, possibleCents: 50000 });
    expect(by["Jan 25-31"]).toMatchObject({ clients: 1, expectedCents: 40000 });
    expect(r.forecast.undated).toMatchObject({ clients: 1, cents: 60000 });
  });
  it("adds up to the forecast totals", () => {
    expect(sum(r.forecast.weeks) + r.forecast.undated.cents).toBe(r.forecast.bestCaseCents);
    expect(sum(r.forecastThisMonth.weeks) + r.forecastThisMonth.undated.cents).toBe(r.forecastThisMonth.bestCaseCents);
  });
  it("splits December too, marking weeks that are over", () => {
    // Dec 1, 2026 is a Tuesday: weeks are Dec 1-6, 7-13, 14-20, 21-27, 28-31.
    expect(r.forecastThisMonth.weeks.map((w) => w.label)).toEqual(["Dec 1-6", "Dec 7-13", "Dec 14-20", "Dec 21-27", "Dec 28-31"]);
    expect(r.forecastThisMonth.weeks.map((w) => w.past)).toEqual([true, true, true, true, false]);
    const dec = Object.fromEntries(r.forecastThisMonth.weeks.map((w) => [w.label, w]));
    // Bills fall on the same day of the month: A on the 2nd, B and C on the 6th, E (past due) on the 20th, D on the 31st.
    expect(dec["Dec 1-6"]).toMatchObject({ clients: 3, expectedCents: 60000 });
    expect(dec["Dec 14-20"]).toMatchObject({ clients: 1, expectedCents: 0, possibleCents: 50000 });
    expect(dec["Dec 28-31"]).toMatchObject({ clients: 1, expectedCents: 40000 });
  });
  it("lists the clients and payments inside each week", () => {
    const by = Object.fromEntries(r.forecast.weeks.map((w) => [w.label, w]));
    expect(by["Jan 4-10"]!.items.map((x) => [x.client, x.monthlyCents])).toEqual([["B", 20000], ["C", 30000]]);
    expect(r.forecast.undated.items.map((x) => x.client)).toEqual(["F"]);
    for (const fc of [r.forecast, r.forecastThisMonth]) {
      expect(fc.weeks.reduce((n, w) => n + w.items.length, 0) + fc.undated.items.length).toBe(fc.rows.length);
      expect(fc.weeks.every((w) => w.items.length === w.clients)).toBe(true);
    }
  });
});

describe("cancel notes", () => {
  const now = new Date("2026-12-29T12:00:00Z");
  const x = { lastPaid: new Map(), onboarding: new Map(), outside: new Map() };
  const line = (kind: "Cancelled" | "Paused (not cancelled)", cents: number) => ({ client: "C", business: "", plan: "Growth", monthlyCents: cents, kind, date: new Date("2026-12-23T12:00:00Z"), reason: "" });
  it("only counts leaving rows as leaving", async () => {
    const { isLeaving } = await import("@/reports/biweekly");
    expect(isLeaving(line("Cancelled", 100))).toBe(true);
    expect(isLeaving(line("Paused (not cancelled)", 100))).toBe(false);
  });
  it("keeps a staying client out of the forecast's not-billing list", () => {
    const rows = [live({ subscriptionId: "w", name: "W", nextChargeDate: new Date("2027-01-06T17:00:00Z"), packageMonthlyCents: 50000 })];
    // A discount ending is left out of cancelAt by the loader, so the client keeps billing.
    const r = buildBiweekly(rows, [], { ...x, cancelAt: new Map() }, now);
    expect(r.forecast.rows.map((f) => f.client)).toEqual(["W"]);
    expect(r.forecast.lostCount).toBe(0);
  });
});

describe("PDF notes", () => {
  it("prints a long note in full across lines without failing", async () => {
    const { biweeklyReportPdf } = await import("@/reports/biweeklyPdf");
    const note = "Paused at his request, until he notifies us he is ready to reinstate. ".repeat(6) + "Averyveryveryverylongunbrokenwordthatisfarwiderthanthecolumnitselfandmustbesplit".repeat(2);
    const r = buildBiweekly([], [], { lastPaid: new Map(), onboarding: new Map(), outside: new Map(), cancelled: [{ client: "Sample Person", business: "Example Co LLC", plan: "Growth", monthlyCents: 65000, kind: "Cancelled", date: new Date("2026-12-23T12:00:00Z"), requestedAt: new Date("2026-12-03T12:00:00Z"), reason: note }] }, new Date("2026-12-29T12:00:00Z"));
    const pdf = await biweeklyReportPdf(r);
    expect(pdf.bytes.length).toBeGreaterThan(1000);
  });
});

describe("unpaid invoice due date", () => {
  const now = new Date("2026-12-29T12:00:00Z");
  const base = { lastPaid: new Map(), onboarding: new Map(), outside: new Map() };
  const rows = [
    live({ subscriptionId: "a", name: "A", status: "UNPAID", nextChargeDate: new Date("2027-02-06T19:00:00Z"), packageMonthlyCents: 10000 }),
    live({ subscriptionId: "b", name: "B", nextChargeDate: new Date("2027-01-08T17:00:00Z"), packageMonthlyCents: 70000 }),
  ];
  it("shows the unpaid invoice's due date and keeps the next recurring date in the notes", async () => {
    const { dueText } = await import("@/reports/biweekly");
    const r = buildBiweekly(rows, [], { ...base, openDue: new Map([["a", new Date("2027-01-06T17:00:00Z")]]) }, now);
    const a = r.active.find((x) => x.client === "A")!;
    expect(dueText(a)).toBe("Due Jan 6, 2027");
    expect(a.notes).toContain("Next invoice after that: Feb 6, 2027");
    const b = r.active.find((x) => x.client === "B")!;
    expect(dueText(b)).toBeNull();
    expect(b.notes).not.toContain("Next invoice after that");
  });
});


describe("offboarding status on a cancelled row", () => {
  it("reads as Done, or as the current step of five", async () => {
    const { offboardingText } = await import("@/reports/biweekly");
    expect(offboardingText({ checks: {}, completedAt: null })).toBe("Step 1 of 5: Confirm the terms");
    expect(offboardingText({ checks: { "terms.notice": { at: "x", by: null }, "terms.dates": { at: "x", by: null } }, completedAt: null })).toBe("Step 2 of 5: Tell the team");
    expect(offboardingText({ checks: {}, completedAt: new Date() })).toBe("Done");
  });
});
