import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { syncSubscriptionsAndCustomers } from "@/stripe/accountSync";
import { resetDb } from "../helpers/db";

const sub = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ id, status, customer: "cus_A", ended_at: status === "canceled" ? 1_790_000_000 : null, ...extra });
const stripe = {
  subscriptions: { list: vi.fn() as ReturnType<typeof vi.fn> },
  customers: { retrieve: vi.fn() as ReturnType<typeof vi.fn> },
  paymentMethods: { retrieve: vi.fn(async () => ({ type: "card", card: { funding: "credit" } })) },
};
const s = stripe as unknown as Stripe;
const feed = (...subs: unknown[]) => stripe.subscriptions.list.mockImplementation(() => (async function* () { for (const x of subs) yield x; })());

let clientId = "";
beforeEach(async () => {
  await resetDb();
  stripe.subscriptions.list.mockReset();
  stripe.customers.retrieve.mockReset();
  stripe.customers.retrieve.mockResolvedValue({ id: "cus_A", deleted: false, address: { state: "FL" }, invoice_settings: {} });
  clientId = (await db.client.create({ data: { name: "Valle Roofing", email: "v@x.co", stripeCustomerId: "cus_A", stripeSubscriptionId: "sub_A", subscriptionStatus: "active", status: "CURRENT" } })).id;
  await db.clientSubscription.create({ data: { clientId, stripeSubscriptionId: "sub_A", status: "active" } });
});

describe("syncSubscriptionsAndCustomers", () => {
  it("applies a pause or cancellation the portal never heard about, and leaves matching subscriptions alone", async () => {
    feed(sub("sub_A", "paused"));
    const r = await syncSubscriptionsAndCustomers(s);
    expect(r.subscriptions).toEqual({ checked: 1, updated: 1, failed: 0 });
    expect((await db.client.findUniqueOrThrow({ where: { id: clientId } })).subscriptionStatus).toBe("paused");

    feed(sub("sub_A", "paused"));
    expect((await syncSubscriptionsAndCustomers(s)).subscriptions.updated).toBe(0);

    feed(sub("sub_A", "canceled"));
    await syncSubscriptionsAndCustomers(s);
    expect((await db.clientSubscription.findUniqueOrThrow({ where: { stripeSubscriptionId: "sub_A" } })).endedAt).not.toBeNull();
  });

  it("does not add rows for old cancelled subscriptions it never recorded, and ignores unknown customers", async () => {
    feed(sub("sub_old", "canceled"));
    const r = await syncSubscriptionsAndCustomers(s);
    expect(r.subscriptions.updated).toBe(0);
    expect(await db.clientSubscription.count()).toBe(1);
  });

  it("re-reads each known customer's billing state, and one failing customer doesn't stop the rest", async () => {
    feed();
    const r = await syncSubscriptionsAndCustomers(s);
    expect(r.customers).toEqual({ checked: 1, failed: 0 });
    expect((await db.client.findUniqueOrThrow({ where: { id: clientId } })).billingState).toBe("FL");

    stripe.customers.retrieve.mockRejectedValue(new Error("boom"));
    expect((await syncSubscriptionsAndCustomers(s)).customers).toEqual({ checked: 1, failed: 1 });
  });
});
