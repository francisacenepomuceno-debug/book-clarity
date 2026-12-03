import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { matchMissingPackages } from "@/settings/launch";
import { resetDb } from "../helpers/db";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth/current", () => ({ getCurrentSession: async () => sessionRef.current }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
const as = (role: string) => (sessionRef.current = { user: { id: "sa", email: "sa@x.co", name: "SA", role, totpEnabled: true }, twoFactorVerified: true });

const sub = (id: string, product: string, priceId = "price_x", ended = 1_700_000_000) => ({ id, created: ended - 1000, ended_at: ended, items: { data: [{ price: { id: priceId, product: { name: product } } }] } });
const stripeWith = (byCustomer: Record<string, unknown[]>) => ({ subscriptions: { list: vi.fn(async ({ customer }: { customer: string }) => ({ data: byCustomer[customer] ?? [] })) } }) as unknown as Stripe;

beforeEach(async () => {
  await resetDb();
  await db.user.create({ data: { id: "sa", email: "sa@x.co", name: "SA", role: "SUPER_ADMIN" } });
  await db.package.create({ data: { name: "Growth", monthlyPriceCents: 50000, onboardingFeeCents: 0, stripePriceId: "price_growth" } as never });
});

describe("match missing packages", () => {
  it("proposes by price id or product name, never changes on check, sets on apply, skips shared and unmatched", async () => {
    as("SUPER_ADMIN");
    const growth = (await db.package.findFirst({ where: { name: "Growth" } }))!;
    const a = await db.client.create({ data: { name: "ByPrice", stripeCustomerId: "cus_a", endedAt: new Date("2026-05-01T12:00:00Z") } });
    const b = await db.client.create({ data: { name: "ByName", stripeCustomerId: "cus_b" } });
    const c = await db.client.create({ data: { name: "Unknown product", stripeCustomerId: "cus_c" } });
    await db.client.create({ data: { name: "Share 1", stripeCustomerId: "cus_s" } });
    await db.client.create({ data: { name: "Share 2", stripeCustomerId: "cus_s" } });
    await db.client.create({ data: { name: "Has package", stripeCustomerId: "cus_h", packageId: growth.id } });
    const stripe = stripeWith({
      cus_a: [sub("sub_a", "Anything", "price_growth")],
      cus_b: [sub("sub_b", "Growth Package")],
      cus_c: [sub("sub_c", "Mystery product")],
      cus_s: [sub("sub_s", "Growth Package")],
    });

    const check = await matchMissingPackages("check", { stripe });
    expect(check.ok && check.applied).toBe(0);
    const rows = check.ok ? check.rows : [];
    const by = (n: string) => rows.find((r) => r.name === n)!;
    expect(by("ByPrice")).toMatchObject({ packageName: "Growth", ended: true });
    expect(by("ByName").packageName).toBe("Growth");
    expect(by("Unknown product")).toMatchObject({ packageName: null });
    expect(by("Unknown product").note).toMatch(/set it by hand/);
    expect(by("Share 1").packageName).toBeNull();
    expect(by("Share 1").note).toMatch(/Shares a Stripe customer/);
    expect(rows.find((r) => r.name === "Has package")).toBeUndefined();
    expect((await db.client.findUnique({ where: { id: a.id } }))!.packageId).toBeNull();

    const apply = await matchMissingPackages("apply", { stripe });
    expect(apply.ok && apply.applied).toBe(2);
    expect((await db.client.findUnique({ where: { id: a.id } }))!.packageId).toBe(growth.id);
    expect((await db.client.findUnique({ where: { id: b.id } }))!.packageId).toBe(growth.id);
    expect((await db.client.findUnique({ where: { id: c.id } }))!.packageId).toBeNull();
    expect(await db.auditLog.count({ where: { action: "client_packages_matched" } })).toBe(1);
  });

  it("is Super Admin only", async () => {
    as("OWNER");
    const r = await matchMissingPackages("check", { stripe: stripeWith({}) });
    expect(r.ok).toBe(false);
  });
});
