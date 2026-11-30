import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { listPackages, savePackage } from "@/packages/packages";
import { resetDb } from "../helpers/db";

const stripeMock = vi.hoisted(() => ({
  products: { create: vi.fn(async () => ({ id: "prod_1" })) },
  prices: { create: vi.fn(async () => ({ id: "price_1" })) },
}));
vi.mock("@/stripe/client", () => ({ getStripe: () => stripeMock }));
const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const OWNER = { user: { id: "o", email: "o@x.co", name: "O", role: "OWNER", totpEnabled: true }, twoFactorVerified: true };
const ADMIN = { user: { id: "a", email: "a@x.co", name: "A", role: "ADMIN", totpEnabled: false }, twoFactorVerified: false };

beforeEach(async () => {
  await resetDb();
  sessionRef.current = OWNER;
  stripeMock.products.create.mockClear();
  stripeMock.prices.create.mockClear();
});

describe("packages", () => {
  it("saves, lists and updates", async () => {
    const r = await savePackage({ name: "Growth", monthlyPriceCents: 65000, onboardingFeeCents: 50000, isCustom: false });
    expect(r.ok).toBe(true);
    const id = (r as { packageId: string }).packageId;
    await savePackage({ id, name: "Growth", monthlyPriceCents: 70000, onboardingFeeCents: 50000, isCustom: false });
    expect((await listPackages()).map((p) => [p.name, p.monthlyPriceCents])).toEqual([["Growth", 70000]]);
  });
  it("allows $0 only for Custom", async () => {
    expect((await savePackage({ name: "Essentials", monthlyPriceCents: 0, onboardingFeeCents: 0, isCustom: false })).ok).toBe(false);
    expect((await savePackage({ name: "Custom", monthlyPriceCents: 0, onboardingFeeCents: 0, isCustom: true })).ok).toBe(true);
  });
  it("Admins can't", async () => {
    sessionRef.current = ADMIN;
    expect((await savePackage({ name: "X", monthlyPriceCents: 1, onboardingFeeCents: 0, isCustom: false })).ok).toBe(false);
  });
});

describe("packages: Stripe product creation", () => {
  it("creates a product + monthly price when the price id is blank, and never replaces an existing one", async () => {
    const r = await savePackage({ name: "Plan X", monthlyPriceCents: 100000, onboardingFeeCents: 0, isCustom: false });
    expect(r.ok).toBe(true);
    expect(stripeMock.prices.create).toHaveBeenCalledWith(
      expect.objectContaining({ product: "prod_1", unit_amount: 100000, recurring: { interval: "month" } }),
      expect.anything(),
    );
    const id = (r as { packageId: string }).packageId;
    expect((await db.package.findUniqueOrThrow({ where: { id } })).stripePriceId).toBe("price_1");
    await savePackage({ id, name: "Plan X", monthlyPriceCents: 120000, onboardingFeeCents: 0, isCustom: false, stripePriceId: "" });
    expect(stripeMock.prices.create).toHaveBeenCalledTimes(1);
    expect((await db.package.findUniqueOrThrow({ where: { id } })).stripePriceId).toBe("price_1");
  });
  it("keeps a price id that was typed in, and saves nothing if Stripe fails", async () => {
    await savePackage({ name: "Typed", monthlyPriceCents: 1000, onboardingFeeCents: 0, isCustom: false, stripePriceId: "price_abc" });
    expect(stripeMock.prices.create).not.toHaveBeenCalled();
    stripeMock.prices.create.mockRejectedValueOnce(new Error("boom"));
    const bad = await savePackage({ name: "Plan Y", monthlyPriceCents: 5000, onboardingFeeCents: 0, isCustom: false });
    expect(bad.ok).toBe(false);
    expect(await db.package.count({ where: { name: "Plan Y" } })).toBe(0);
  });
});
