import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { cancelPriceIncrease, runPriceChanges, schedulePriceIncrease } from "@/billing/priceChanges";
import { addMonth, firstBillOnOrAfter } from "@/domain/priceChange";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const stripeRef: { current: unknown } = { current: null };
vi.mock("@/stripe/client", () => ({ getStripe: () => stripeRef.current }));
const ghl = vi.hoisted(() => ({ upsert: vi.fn(), send: vi.fn() }));
vi.mock("@/ghl/client", () => ({ ghlConfigured: () => true, ghlUpsertContact: ghl.upsert, ghlSendMessage: ghl.send, GhlError: class extends Error {} }));

const ts = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
type Sub = { id: string; amount: number; periodEnd: string; discounts?: unknown[] };
function fakeStripe(subs: Sub[]) {
  const byId = new Map(subs.map((s) => [s.id, s]));
  return {
    subs: byId,
    prices: {
      retrieve: vi.fn(async () => ({ id: "price_growth_650", product: "prod_growth", currency: "usd", recurring: { interval: "month", interval_count: 1 } })),
      create: vi.fn(async (p: { unit_amount: number }) => ({ id: `price_new_${p.unit_amount}` })),
    },
    subscriptions: {
      retrieve: vi.fn(async (id: string) => {
        const s = byId.get(id)!;
        return {
          id,
          status: "active",
          discounts: s.discounts ?? [],
          default_payment_method: { type: "us_bank_account" },
          customer: { id: "cus" },
          items: { data: [{ id: `si_${id}`, quantity: 1, current_period_end: ts(s.periodEnd), price: { id: `price_${s.amount}`, unit_amount: s.amount, currency: "usd", recurring: { interval: "month", interval_count: 1 }, product: { id: "prod_growth", name: "Growth Package" } } }] },
        };
      }),
      update: vi.fn(async () => ({})),
    },
  };
}
const s = () => stripeRef.current as ReturnType<typeof fakeStripe>;
const as = (role: string) => (sessionRef.current = { user: { id: "u1", email: "jose@bc.test", name: "Jose", role, totpEnabled: true }, twoFactorVerified: true });

let pkg = "";
const client = async (name: string, sub: string) => (await db.client.create({ data: { name, email: `${sub}@x.co`, packageId: pkg, stripeSubscriptionId: sub, stripeCustomerId: `cus_${sub}`, status: "CURRENT" } })).id;

beforeEach(async () => {
  await resetDb();
  await db.user.create({ data: { id: "u1", email: "jose@bc.test", name: "Jose", role: "OWNER" } });
  pkg = (await db.package.create({ data: { name: "Growth", monthlyPriceCents: 65000, onboardingFeeCents: 50000, stripePriceId: "price_growth_650" } })).id;
  as("OWNER");
  ghl.upsert.mockReset().mockResolvedValue("ct");
  ghl.send.mockReset().mockResolvedValue("m");
  stripeRef.current = fakeStripe([]);
});

describe("dates", () => {
  it("first bill on or after the start date, month by month", () => {
    expect(firstBillOnOrAfter(new Date("2026-12-20T15:00:00Z"), new Date("2027-01-01T05:00:00Z")).toISOString()).toBe("2027-01-20T15:00:00.000Z");
    expect(firstBillOnOrAfter(new Date("2027-01-05T15:00:00Z"), new Date("2027-01-01T05:00:00Z")).toISOString()).toBe("2027-01-05T15:00:00.000Z");
    expect(addMonth(new Date("2027-01-31T12:00:00Z")).toISOString()).toBe("2027-02-28T12:00:00.000Z");
  });
});

describe("scheduling a price increase", () => {
  const now = new Date("2026-11-22T15:00:00Z");
  it("Owners schedule it: a new Stripe price on the same product, and the package is unchanged until the start date", async () => {
    const r = await schedulePriceIncrease({ packageId: pkg, newMonthlyCents: 70000, startsOn: "2027-01-01" }, now);
    expect(r.ok).toBe(true);
    expect(s().prices.create).toHaveBeenCalledWith(expect.objectContaining({ product: "prod_growth", unit_amount: 70000, currency: "usd", recurring: { interval: "month", interval_count: 1 } }), expect.anything());
    const c = await db.priceChange.findFirstOrThrow();
    expect(c).toMatchObject({ oldMonthlyCents: 65000, newMonthlyCents: 70000, oldStripePriceId: "price_growth_650", newStripePriceId: "price_new_70000" });
    expect((await db.package.findUniqueOrThrow({ where: { id: pkg } })).monthlyPriceCents).toBe(65000);
    expect(await db.auditLog.count({ where: { action: "price_change_scheduled" } })).toBe(1);
  });

  it("needs 30 days' notice, one change at a time, and Owner or Super Admin", async () => {
    expect(await schedulePriceIncrease({ packageId: pkg, newMonthlyCents: 70000, startsOn: "2026-12-10" }, now)).toMatchObject({ ok: false, error: expect.stringMatching(/at least 30 days/) });
    as("ADMIN");
    expect((await schedulePriceIncrease({ packageId: pkg, newMonthlyCents: 70000, startsOn: "2027-01-01" }, now)).ok).toBe(false);
    as("SUPER_ADMIN");
    expect((await schedulePriceIncrease({ packageId: pkg, newMonthlyCents: 70000, startsOn: "2027-01-01" }, now)).ok).toBe(true);
    expect(await schedulePriceIncrease({ packageId: pkg, newMonthlyCents: 72000, startsOn: "2027-02-01" }, now)).toMatchObject({ ok: false, error: expect.stringMatching(/already has a price change/) });
  });

  it("refuses Custom packages and packages without a Stripe price", async () => {
    await db.package.update({ where: { id: pkg }, data: { stripePriceId: null } });
    expect(await schedulePriceIncrease({ packageId: pkg, newMonthlyCents: 70000, startsOn: "2027-01-01" }, now)).toMatchObject({ ok: false, error: expect.stringMatching(/Stripe price first/) });
    await db.package.update({ where: { id: pkg }, data: { isCustom: true } });
    expect(await schedulePriceIncrease({ packageId: pkg, newMonthlyCents: 70000, startsOn: "2027-01-01" }, now)).toMatchObject({ ok: false, error: expect.stringMatching(/Custom packages/) });
  });
});

describe("the daily run", () => {
  const scheduledOn = new Date("2026-11-22T15:00:00Z");
  let full = "";
  let discounted = "";
  let custom = "";
  beforeEach(async () => {
    full = await client("Full Price", "sub_full");
    discounted = await client("With Coupon", "sub_disc");
    custom = await client("Custom 500", "sub_cust");
    stripeRef.current = fakeStripe([
      // Bills on the 20th: Dec 20 is still old price; Jan 20 is the first bill on/after Jan 1.
      { id: "sub_full", amount: 65000, periodEnd: "2026-12-20T15:00:00Z" },
      { id: "sub_disc", amount: 65000, periodEnd: "2026-12-20T15:00:00Z", discounts: ["di_1"] },
      { id: "sub_cust", amount: 50000, periodEnd: "2026-12-20T15:00:00Z" },
    ]);
    await schedulePriceIncrease({ packageId: pkg, newMonthlyCents: 70000, startsOn: "2027-01-01" }, scheduledOn);
  });

  it("never emails or moves current clients, however close their next bill is", async () => {
    // Dec 21 is 30 days before a Jan 20 bill (the old notice-and-move rule); Jan 2 is after the start date.
    for (const sub of ["sub_full", "sub_disc", "sub_cust"]) s().subs.get(sub)!.periodEnd = "2027-01-20T15:00:00Z";
    for (const day of ["2026-11-25", "2026-12-21", "2027-01-02", "2027-01-10"]) await runPriceChanges(new Date(`${day}T15:00:00Z`));
    expect(await db.notification.count()).toBe(0);
    expect(ghl.send).not.toHaveBeenCalled();
    expect(s().subscriptions.update).not.toHaveBeenCalled();
    expect(s().subscriptions.retrieve).not.toHaveBeenCalled();
    expect(await db.priceChangeMove.count()).toBe(0);
  });

  it("switches the package on the start date, so new clients get the new price", async () => {
    await runPriceChanges(new Date("2026-12-31T15:00:00Z"));
    expect((await db.package.findUniqueOrThrow({ where: { id: pkg } })).monthlyPriceCents).toBe(65000);
    expect(await runPriceChanges(new Date("2027-01-01T06:00:00Z"))).toMatchObject({ switched: 1 });
    expect(await db.package.findUniqueOrThrow({ where: { id: pkg } })).toMatchObject({ monthlyPriceCents: 70000, stripePriceId: "price_new_70000" });
    expect(await runPriceChanges(new Date("2027-01-02T06:00:00Z"))).toMatchObject({ switched: 0 });
  });

  it("can be cancelled until the package has switched; not after", async () => {
    const c = await db.priceChange.findFirstOrThrow();
    await runPriceChanges(new Date("2027-01-02T15:00:00Z"));
    expect(await cancelPriceIncrease(c.id)).toMatchObject({ ok: false, error: expect.stringMatching(/already started/) });
  });

  it("a cancelled change does nothing", async () => {
    const c = await db.priceChange.findFirstOrThrow();
    expect(await cancelPriceIncrease(c.id)).toEqual({ ok: true });
    s().subs.get("sub_full")!.periodEnd = "2027-01-20T15:00:00Z";
    expect(await runPriceChanges(new Date("2027-01-02T15:00:00Z"))).toMatchObject({ switched: 0 });
    expect((await db.package.findUniqueOrThrow({ where: { id: pkg } })).monthlyPriceCents).toBe(65000);
  });
});

describe("current clients are never touched", () => {
  it("the package switches for new clients; even a leftover 'email and move' setting does nothing", async () => {
    await db.setting.upsert({ where: { key: "priceChangeExistingClients" }, create: { key: "priceChangeExistingClients", value: { on: true } }, update: { value: { on: true } } });
    await client("Full Price", "sub_hold");
    stripeRef.current = fakeStripe([{ id: "sub_hold", amount: 65000, periodEnd: "2027-01-20T15:00:00Z" }]);
    await schedulePriceIncrease({ packageId: pkg, newMonthlyCents: 70000, startsOn: "2027-01-01" }, new Date("2026-11-20T15:00:00Z"));

    expect(await runPriceChanges(new Date("2027-01-02T15:00:00Z"))).toEqual({ switched: 1 });
    expect((await db.package.findUniqueOrThrow({ where: { id: pkg } })).monthlyPriceCents).toBe(70000);
    expect(await runPriceChanges(new Date("2027-01-21T15:00:00Z"))).toEqual({ switched: 0 });
    expect(await db.notification.count()).toBe(0);
    expect(s().subscriptions.update).not.toHaveBeenCalled();
    expect(ghl.send).not.toHaveBeenCalled();
  });
});
