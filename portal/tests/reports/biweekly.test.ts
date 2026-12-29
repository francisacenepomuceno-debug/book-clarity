import { vi } from "vitest";
vi.mock("server-only", () => ({}));
import { describe, expect, it } from "vitest";
import { buildBiweekly, planOf, type LiveLine, type AceLine } from "@/reports/biweekly";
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
    expect(r.packages).toEqual([{ name: "Essentials", clients: 2, cents: 70000 }, { name: "Growth", clients: 1, cents: 65000 }, { name: "Custom", clients: 1, cents: 150000 }]);
    expect(planOf("Enterprise Plus")).toBe("Enterprise");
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
