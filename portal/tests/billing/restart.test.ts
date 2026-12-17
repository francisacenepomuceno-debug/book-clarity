import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { restartClientNow } from "@/billing/restart";
import { dayInTz } from "@/lib/format";
import { resetDb } from "../helpers/db";

const DAY = 86400_000;
const inDays = (n: number) => dayInTz(new Date(Date.now() + n * DAY));
const subObj = (id: string, o: Record<string, unknown> = {}) => ({ id, customer: "cus_S", status: "trialing", ended_at: null, cancel_at: null, metadata: {}, items: { data: [] }, ...o });
const stripe = {
  customers: { retrieve: vi.fn(async (_id: string) => ({ id: "cus_S", deleted: false, invoice_settings: { default_payment_method: "pm_1" } })) },
  prices: { retrieve: vi.fn(async (_id: string) => ({ id: "price_g", product: "prod_G" })) },
  subscriptions: { create: vi.fn(async (_p: Record<string, unknown>, _o?: unknown) => subObj("sub_new")) },
};
const s = stripe as unknown as Stripe;
let clientId = "";
let pkgId = "";
const input = (o: Partial<Parameters<typeof restartClientNow>[0]> = {}) => ({ clientId, packageId: pkgId, monthlyCents: 70000, firstChargeOn: inDays(10), ...o });

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  pkgId = (await db.package.create({ data: { name: "Growth", monthlyPriceCents: 65000, onboardingFeeCents: 0, stripePriceId: "price_g" } })).id;
  clientId = (await db.client.create({ data: { name: "Stand In Co", email: "s@x.co", stripeCustomerId: "cus_S", stripeSubscriptionId: "sub_old", subscriptionStatus: "canceled", status: "CURRENT", packageId: pkgId, endedAt: new Date(Date.now() - 5 * DAY) } })).id;
  await db.clientSubscription.create({ data: { clientId, stripeSubscriptionId: "sub_old", packageId: pkgId, status: "canceled", endedAt: new Date(Date.now() - 5 * DAY) } });
});

describe("restart a cancelled client", () => {
  it("starts a new subscription billed on the chosen date, at the chosen price, and the client is active again on it", async () => {
    const r = await restartClientNow(input(), null, s);
    expect(r).toMatchObject({ ok: true, subscriptionId: "sub_new", monthlyCents: 70000 });
    const p = stripe.subscriptions.create.mock.calls[0][0];
    expect(p).toMatchObject({ customer: "cus_S", default_payment_method: "pm_1", proration_behavior: "none", payment_settings: { payment_method_types: ["card", "us_bank_account"] }, metadata: { portalClientId: clientId, bc_restart: "1" } });
    // $700 is not the package's list price, so the price is set explicitly on the package's product.
    expect(p.items).toEqual([{ price_data: { currency: "usd", product: "prod_G", unit_amount: 70000, recurring: { interval: "month" } } }]);
    expect(p.trial_end).toBeGreaterThan(Date.now() / 1000);
    const row = await db.clientSubscription.findUniqueOrThrow({ where: { stripeSubscriptionId: "sub_new" } });
    expect(row).toMatchObject({ clientId, packageId: pkgId, endedAt: null });
    const c = await db.client.findUniqueOrThrow({ where: { id: clientId } });
    expect(c).toMatchObject({ stripeSubscriptionId: "sub_new", endedAt: null });
    expect(await db.auditLog.count({ where: { action: "subscription_restarted" } })).toBe(1);
  });

  it("uses the package's own price when the amount is unchanged, and bills right away when the date is today", async () => {
    await restartClientNow(input({ monthlyCents: 65000, firstChargeOn: dayInTz(new Date()) }), null, s);
    const p = stripe.subscriptions.create.mock.calls[0][0];
    expect(p.items).toEqual([{ price: "price_g" }]);
    expect(p.trial_end).toBeUndefined();
  });

  it("refuses a past date, a date too far away, and a client with nothing cancelled", async () => {
    expect(await restartClientNow(input({ firstChargeOn: inDays(-1) }), null, s)).toMatchObject({ ok: false, error: expect.stringMatching(/past/) });
    expect(await restartClientNow(input({ firstChargeOn: inDays(200) }), null, s)).toMatchObject({ ok: false, error: expect.stringMatching(/at most/) });
    await db.clientSubscription.deleteMany({});
    await db.client.update({ where: { id: clientId }, data: { endedAt: null, stripeSubscriptionId: null } });
    expect(await restartClientNow(input(), null, s)).toMatchObject({ ok: false, error: expect.stringMatching(/no cancelled/) });
    expect(stripe.subscriptions.create).not.toHaveBeenCalled();
  });

  it("won't start a package the client already pays for, ACE clients, or a customer with no saved payment method", async () => {
    await db.clientSubscription.create({ data: { clientId, stripeSubscriptionId: "sub_live", packageId: pkgId, status: "active" } });
    expect(await restartClientNow(input(), null, s)).toMatchObject({ ok: false, error: expect.stringMatching(/already pays for Growth/) });
    await db.clientSubscription.delete({ where: { stripeSubscriptionId: "sub_live" } });

    stripe.customers.retrieve.mockResolvedValueOnce({ id: "cus_S", deleted: false, invoice_settings: { default_payment_method: null } } as never);
    expect(await restartClientNow(input(), null, s)).toMatchObject({ ok: false, error: expect.stringMatching(/no saved payment method/) });

    await db.client.update({ where: { id: clientId }, data: { type: "ACE" } });
    expect(await restartClientNow(input(), null, s)).toMatchObject({ ok: false, error: expect.stringMatching(/ACE/) });
    expect(stripe.subscriptions.create).not.toHaveBeenCalled();
  });

  it("reports a Stripe error without changing the client", async () => {
    stripe.subscriptions.create.mockRejectedValueOnce(new Error("card_declined"));
    const r = await restartClientNow(input(), null, s);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/card_declined/) });
    expect(await db.clientSubscription.count({ where: { stripeSubscriptionId: "sub_new" } })).toBe(0);
    expect((await db.client.findUniqueOrThrow({ where: { id: clientId } })).stripeSubscriptionId).toBe("sub_old");
  });
});
