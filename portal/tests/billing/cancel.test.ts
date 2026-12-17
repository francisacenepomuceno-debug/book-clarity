import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { cancelClientNow, keepSubscriptionNow } from "@/billing/cancel";
import { can } from "@/auth/permissions";
import { resetDb } from "../helpers/db";

const end = Math.floor(new Date("2027-01-15").getTime() / 1000);
const subObj = (id: string, o: Record<string, unknown> = {}) => ({ id, customer: "cus_V", status: "active", ended_at: null, cancel_at: null, metadata: {}, items: { data: [] }, ...o });
const stripe = {
  subscriptions: {
    update: vi.fn(async (id: string, p: Record<string, unknown>, _o?: unknown) => subObj(id, { cancel_at: p.cancel_at_period_end ? end : null })),
    cancel: vi.fn(async (id: string, _p?: unknown) => subObj(id, { status: "canceled", ended_at: Math.floor(Date.now() / 1000) })),
  },
};
const s = stripe as unknown as Stripe;
let clientId = "";
const input = (o: Partial<Parameters<typeof cancelClientNow>[0]> = {}) => ({ clientId, subscriptionId: "sub_1", when: "period_end" as const, reason: "Price", note: "", ...o });

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  clientId = (await db.client.create({ data: { name: "Valle Roofing", email: "v@x.co", stripeCustomerId: "cus_V", stripeSubscriptionId: "sub_1", subscriptionStatus: "active", status: "CURRENT" } })).id;
  await db.clientSubscription.createMany({ data: [{ clientId, stripeSubscriptionId: "sub_1", status: "active" }, { clientId, stripeSubscriptionId: "sub_2", status: "active" }] });
});

describe("cancel a subscription", () => {
  it("schedules a cancel at period end, keeps the client active, and can be undone", async () => {
    const r = await cancelClientNow(input({ note: " too pricey " }), null, s);
    expect(r).toMatchObject({ ok: true, scheduled: 1, canceled: 0 });
    expect(stripe.subscriptions.update.mock.calls[0][1]).toMatchObject({ cancel_at_period_end: true });
    const row = await db.clientSubscription.findFirstOrThrow({ where: { stripeSubscriptionId: "sub_1" } });
    expect(row.cancelAt).toEqual(new Date(end * 1000));
    expect(row.cancelReason).toBe("Price: too pricey");
    expect(row.endedAt).toBeNull();
    expect((await db.client.findUniqueOrThrow({ where: { id: clientId } })).endedAt).toBeNull();
    expect(await db.auditLog.count({ where: { action: "subscription_cancel_scheduled" } })).toBe(1);

    expect((await keepSubscriptionNow(clientId, "sub_1", null, s)).ok).toBe(true);
    const back = await db.clientSubscription.findFirstOrThrow({ where: { stripeSubscriptionId: "sub_1" } });
    expect(back.cancelAt).toBeNull();
    expect(back.cancelReason).toBeNull();
    expect((await keepSubscriptionNow(clientId, "sub_1", null, s)).ok).toBe(false);
  });

  it("cancels immediately without proration; the client ends only when the last one does", async () => {
    const r = await cancelClientNow(input({ when: "now" }), null, s);
    expect(r).toMatchObject({ ok: true, canceled: 1 });
    expect(stripe.subscriptions.cancel.mock.calls[0][1]).toMatchObject({ prorate: false, invoice_now: false });
    let c = await db.client.findUniqueOrThrow({ where: { id: clientId } });
    expect(c.endedAt).toBeNull();
    expect(c.stripeSubscriptionId).toBe("sub_2"); // the other package becomes the main one
    const all = await cancelClientNow(input({ subscriptionId: "all", when: "now" }), null, s);
    expect(all.ok).toBe(true);
    c = await db.client.findUniqueOrThrow({ where: { id: clientId } });
    expect(c.endedAt).not.toBeNull();
  });

  it("when the main package ends, the client's commission terms stay with it and the new main package's own terms move up", async () => {
    const g = await db.package.create({ data: { name: "Growth", monthlyPriceCents: 70000, onboardingFeeCents: 0 } });
    const ap = await db.package.create({ data: { name: "AP/AR", monthlyPriceCents: 60000, onboardingFeeCents: 0 } });
    await db.client.update({ where: { id: clientId }, data: { packageId: g.id, commissionMonthsBeforePortal: 1, commissionWindowMonths: 6 } });
    await db.clientSubscription.update({ where: { stripeSubscriptionId: "sub_1" }, data: { packageId: g.id } });
    await db.clientSubscription.update({ where: { stripeSubscriptionId: "sub_2" }, data: { packageId: ap.id, commissionMonthsBeforePortal: 7, commissionWindowMonths: null } });
    await cancelClientNow(input({ when: "now" }), null, s);
    const c = await db.client.findUniqueOrThrow({ where: { id: clientId } });
    expect(c).toMatchObject({ stripeSubscriptionId: "sub_2", packageId: ap.id, commissionMonthsBeforePortal: 7, commissionWindowMonths: null });
    expect(await db.clientSubscription.findUniqueOrThrow({ where: { stripeSubscriptionId: "sub_1" } })).toMatchObject({ commissionMonthsBeforePortal: 1, commissionWindowMonths: 6 });
    expect(await db.clientSubscription.findUniqueOrThrow({ where: { stripeSubscriptionId: "sub_2" } })).toMatchObject({ commissionMonthsBeforePortal: 0, commissionWindowMonths: null });
  });

  it("a restart of the same package keeps its terms on the client (one shared window)", async () => {
    const g = await db.package.create({ data: { name: "Growth", monthlyPriceCents: 70000, onboardingFeeCents: 0 } });
    await db.client.update({ where: { id: clientId }, data: { packageId: g.id, commissionMonthsBeforePortal: 1, commissionWindowMonths: 6 } });
    await db.clientSubscription.updateMany({ data: { packageId: g.id } });
    await cancelClientNow(input({ when: "now" }), null, s);
    expect(await db.client.findUniqueOrThrow({ where: { id: clientId } })).toMatchObject({ stripeSubscriptionId: "sub_2", commissionMonthsBeforePortal: 1, commissionWindowMonths: 6 });
  });

  it("cancels all packages at once", async () => {
    const r = await cancelClientNow(input({ subscriptionId: "all" }), null, s);
    expect(r).toMatchObject({ ok: true, scheduled: 2 });
    expect(stripe.subscriptions.update).toHaveBeenCalledTimes(2);
  });

  it("refuses a missing reason, ended clients, unknown subscriptions, and reports Stripe failures", async () => {
    expect((await cancelClientNow(input({ reason: "" }), null, s)).ok).toBe(false);
    expect((await cancelClientNow(input({ subscriptionId: "sub_nope" }), null, s)).ok).toBe(false);
    stripe.subscriptions.update.mockRejectedValueOnce(new Error("boom"));
    const f = await cancelClientNow(input(), null, s);
    expect(f.ok).toBe(false);
    expect((await db.clientSubscription.findFirstOrThrow({ where: { stripeSubscriptionId: "sub_1" } })).cancelAt).toBeNull();
    await db.client.update({ where: { id: clientId }, data: { endedAt: new Date("2026-01-01") } });
    expect((await cancelClientNow(input(), null, s)).ok).toBe(false);
  });

  it("is allowed for the Super Admin and Owners only", () => {
    expect(can("SUPER_ADMIN", "clients.cancel")).toBe(true);
    expect(can("OWNER", "clients.cancel")).toBe(true);
    expect(can("ADMIN", "clients.cancel")).toBe(false);
  });
});
