import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { addExecutive, affiliateRateProblem, setClientCommission, setExecutiveKind, setExecutiveW9 } from "@/commissions/splits";
import { recordPaymentCommission } from "@/commissions/engine";
import { affiliateProblem } from "@/domain/affiliate";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));

const OWNER = { user: { id: "owner1", email: "o@x.co", name: "Owner", role: "OWNER", totpEnabled: true }, twoFactorVerified: true };
const from = new Date("2026-01-01T05:00:00Z");

let direct: string;
let ace: string;
let joe: string;
let jose: string;

async function paidInvoice(clientId: string, n: number, month: number, extra: { onboardingCents?: number; subtotal?: number } = {}) {
  const at = new Date(Date.UTC(2026, month - 1, 15, 15));
  return db.invoice.create({
    data: {
      stripeInvoiceId: `in_${clientId}_${n}`, clientId, status: "paid", kind: "SUBSCRIPTION",
      subtotalCents: extra.subtotal ?? 80000, totalCents: extra.subtotal ?? 80000, amountPaidCents: extra.subtotal ?? 80000,
      onboardingCents: extra.onboardingCents ?? 0, paidAt: at, periodStart: at, periodEnd: at,
    },
  });
}

beforeEach(async () => {
  await resetDb();
  sessionRef.current = OWNER;
  direct = (await db.client.create({ data: { name: "Direct Co", stripeCustomerId: "cus_d", stripeSubscriptionId: "sub_d", status: "CURRENT", type: "DIRECT" } })).id;
  ace = (await db.client.create({ data: { name: "Ace Co", stripeCustomerId: "cus_a", status: "CURRENT", type: "ACE" } })).id;
  joe = (await db.executive.create({ data: { name: "Joe Test", kind: "AFFILIATE" } })).id;
  jose = (await db.executive.create({ data: { name: "Jose Test" } })).id;
});

describe("affiliateProblem", () => {
  it("only affiliates are checked: exactly 10%, never ACE", () => {
    const a = { name: "Joe", kind: "AFFILIATE" as const };
    expect(affiliateProblem([{ ...a, rateBp: 1000 }], "DIRECT")).toBeNull();
    expect(affiliateProblem([{ ...a, rateBp: 500 }], "DIRECT")).toMatch(/exactly 10%/);
    expect(affiliateProblem([{ ...a, rateBp: 1000 }], "ACE")).toMatch(/ACE/);
    expect(affiliateProblem([{ name: "Jose", kind: "PARTNER", rateBp: 500 }], "ACE")).toBeNull();
  });
});

describe("setClientCommission with an affiliate", () => {
  it("accepts 10% on a direct client, refuses other rates and any ACE client", async () => {
    expect((await setClientCommission(direct, { shares: [{ executiveId: joe, ratePercent: 10 }], effectiveFrom: from })).ok).toBe(true);
    expect(await setClientCommission(direct, { shares: [{ executiveId: joe, ratePercent: 12 }], effectiveFrom: new Date("2026-02-01T05:00:00Z") })).toMatchObject({ ok: false, error: expect.stringMatching(/exactly 10%/) });
    expect(await setClientCommission(ace, { shares: [{ executiveId: joe, ratePercent: 10 }], effectiveFrom: from })).toMatchObject({ ok: false, error: expect.stringMatching(/ACE/) });
    expect(await db.commissionShare.count({ where: { clientId: ace } })).toBe(0);
  });

  it("a partner still works on ACE and at any rate", async () => {
    expect((await setClientCommission(ace, { shares: [{ executiveId: jose, ratePercent: 7 }], effectiveFrom: from })).ok).toBe(true);
  });
});

describe("what an affiliate earns", () => {
  it("10% of the package for 12 paid months, never the onboarding fee, and nothing after cancel", async () => {
    await setClientCommission(direct, { shares: [{ executiveId: joe, ratePercent: 10 }], effectiveFrom: from });
    // $800 invoice of which $300 is the onboarding fee: commission is on $500
    const first = await paidInvoice(direct, 1, 1, { subtotal: 80000, onboardingCents: 30000 });
    await recordPaymentCommission(first.id);
    expect((await db.commissionEntry.findMany({ where: { executiveId: joe } })).map((e) => e.amountCents)).toEqual([5000]);
    // 12 paid months then no more (the first counts as month 1)
    for (let m = 2; m <= 12; m++) await recordPaymentCommission((await paidInvoice(direct, m, m)).id);
    expect(await db.commissionEntry.count({ where: { executiveId: joe, kind: "EARNED" } })).toBe(12);
    await recordPaymentCommission((await paidInvoice(direct, 13, 12)).id);
    expect(await db.commissionEntry.count({ where: { executiveId: joe, kind: "EARNED" } })).toBe(12);
  });

  it("a cancelled client brings no further payments, so nothing further is earned", async () => {
    await setClientCommission(direct, { shares: [{ executiveId: joe, ratePercent: 10 }], effectiveFrom: from });
    await recordPaymentCommission((await paidInvoice(direct, 1, 1)).id);
    await db.client.update({ where: { id: direct }, data: { status: "ENDED", endedAt: new Date("2026-02-01T00:00:00Z") } });
    expect(await db.commissionEntry.count({ where: { executiveId: joe } })).toBe(1);
  });

  it("an affiliate share that is somehow on an ACE client earns nothing", async () => {
    await db.commissionShare.create({ data: { clientId: ace, executiveId: joe, rateBp: 1000, effectiveFrom: from, createdById: "owner1" } });
    await db.commissionShare.create({ data: { clientId: ace, executiveId: jose, rateBp: 500, effectiveFrom: from, createdById: "owner1" } });
    await recordPaymentCommission((await paidInvoice(ace, 1, 1)).id);
    expect(await db.commissionEntry.count({ where: { executiveId: joe } })).toBe(0);
  });
});

describe("lead people", () => {
  it("an affiliate on a lead must be exactly 10%", async () => {
    expect(await affiliateRateProblem([{ executiveId: joe, ratePercent: 10 }, { executiveId: jose, ratePercent: 5 }])).toBeNull();
    expect(await affiliateRateProblem([{ executiveId: joe, ratePercent: 5 }])).toMatch(/exactly 10%/);
  });
});

describe("adding an affiliate", () => {
  it("creates the person as an Affiliate when asked, a Partner otherwise", async () => {
    const a = await addExecutive("Pat Referrer", "AFFILIATE");
    const b = await addExecutive("Sam Partner");
    expect(a.ok && b.ok).toBe(true);
    expect((await db.executive.findUniqueOrThrow({ where: { name: "Pat Referrer" } })).kind).toBe("AFFILIATE");
    expect((await db.executive.findUniqueOrThrow({ where: { name: "Sam Partner" } })).kind).toBe("PARTNER");
  });
});

describe("type and W-9", () => {
  it("can't make someone an affiliate while they have another rate or ACE clients, and can once clean", async () => {
    await setClientCommission(direct, { shares: [{ executiveId: jose, ratePercent: 5 }], effectiveFrom: from });
    expect(await setExecutiveKind(jose, "AFFILIATE")).toMatchObject({ ok: false, error: expect.stringMatching(/other than 10%/) });
    await db.commissionShare.deleteMany({ where: { executiveId: jose } });
    await setClientCommission(ace, { shares: [{ executiveId: jose, ratePercent: 10 }], effectiveFrom: from });
    expect(await setExecutiveKind(jose, "AFFILIATE")).toMatchObject({ ok: false, error: expect.stringMatching(/ACE/) });
    await db.commissionShare.deleteMany({ where: { executiveId: jose } });
    expect(await setExecutiveKind(jose, "AFFILIATE")).toEqual({ ok: true });
    expect((await db.executive.findUniqueOrThrow({ where: { id: jose } })).kind).toBe("AFFILIATE");
  });

  it("records the W-9 status and when", async () => {
    const at = new Date("2026-12-12T12:00:00Z");
    expect(await setExecutiveW9(joe, "RECEIVED", at)).toEqual({ ok: true });
    expect(await db.executive.findUniqueOrThrow({ where: { id: joe } })).toMatchObject({ w9Status: "RECEIVED", w9At: at });
    await setExecutiveW9(joe, "NOT_REQUESTED");
    expect(await db.executive.findUniqueOrThrow({ where: { id: joe } })).toMatchObject({ w9Status: "NOT_REQUESTED", w9At: null });
  });
});
