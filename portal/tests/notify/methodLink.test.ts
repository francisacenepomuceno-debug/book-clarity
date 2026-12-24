import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { onSubscriptionMethodSaved, startSubscriptionMethodUpdate, subscriptionMethodLink } from "@/notify/methodLink";
import { handleStripeEvent } from "@/stripe/webhook";
import { verifyLink } from "@/lib/links";
import { resetDb } from "../helpers/db";

const ghl = vi.hoisted(() => ({ upsert: vi.fn(async () => "ct_1"), send: vi.fn(async (_m: unknown) => "msg") }));
vi.mock("@/ghl/client", () => ({ ghlConfigured: () => true, ghlUpsertContact: ghl.upsert, ghlSendMessage: ghl.send, ghlEnsureContactEmail: async (id: string) => id, GhlError: class extends Error {} }));

const SUB = "sub_AAAAAAAA0001";
const OTHER = "sub_BBBBBBBB0002";
const as = (f: unknown) => f as unknown as Stripe;

function fake(over: { collection?: string; fixedFee?: boolean; status?: string; customer?: string; siCustomer?: string; kept?: boolean; current?: string | null; retrieveFails?: boolean } = {}) {
  const state = { dpm: over.current ?? "pm_old" };
  return {
    subscriptions: {
      retrieve: vi.fn(async (id: string) => {
        if (over.retrieveFails) throw new Error("No such subscription");
        return { id, status: over.status ?? "active", customer: over.customer ?? "cus_1", collection_method: over.collection ?? "charge_automatically", default_payment_method: state.dpm, items: { data: over.fixedFee ? [{ price: { nickname: null, product: { name: "3% Credit Card Fee" } } }] : [{ price: { nickname: null, product: { name: "Growth" } } }] } };
      }),
      update: vi.fn(async (_id: string, p: { default_payment_method: string }) => { if (over.kept !== false) state.dpm = p.default_payment_method; return {}; }),
    },
    customers: { update: vi.fn(async () => ({})) },
    checkout: { sessions: { create: vi.fn(async (_p: Record<string, unknown>) => ({ url: "https://checkout.stripe.test/cs_1" })) } },
    setupIntents: { retrieve: vi.fn(async () => ({ id: "seti_1", customer: over.siCustomer ?? "cus_1", payment_method: { id: "pm_new", type: "us_bank_account", us_bank_account: { last4: "6789" } } })) },
  };
}
const si = (id = SUB) => ({ id: "seti_1", metadata: { kind: "SUBSCRIPTION_PAYMENT_UPDATE", subscriptionId: id } }) as unknown as Stripe.SetupIntent;
const token = (id = SUB) => subscriptionMethodLink(id, "https://p.test").split("/pay/method/")[1];

beforeEach(async () => {
  await resetDb();
  ghl.send.mockClear();
  await db.client.create({ data: { id: "c1", name: "Ana Diaz", companyName: "Acme Roofing", email: "ana@acme.test", status: "CURRENT", stripeCustomerId: "cus_1", stripeSubscriptionId: SUB } });
});

describe("per-account payment link", () => {
  it("is signed for one subscription and a tampered or other-purpose token is refused", async () => {
    expect(verifyLink("sub-payment", token())).toBe(SUB);
    expect(verifyLink("sub-payment", `${OTHER}.${token().split(".")[1]}`)).toBeNull();
    expect(verifyLink("update-payment", token())).toBeNull();
    expect(await startSubscriptionMethodUpdate(`${OTHER}.bad`, "https://p.test", as(fake()))).toHaveProperty("error");
  });

  it("opens a Stripe setup page for the subscription's customer, tagged with that subscription", async () => {
    const f = fake();
    const r = await startSubscriptionMethodUpdate(token(), "https://p.test", as(f));
    expect(r).toEqual({ url: "https://checkout.stripe.test/cs_1" });
    expect(f.checkout.sessions.create.mock.calls[0][0]).toMatchObject({ mode: "setup", customer: "cus_1", setup_intent_data: { metadata: { kind: "SUBSCRIPTION_PAYMENT_UPDATE", subscriptionId: SUB } } });
  });

  it("is no longer active for a cancelled or missing subscription", async () => {
    expect(await startSubscriptionMethodUpdate(token(), "https://p.test", as(fake({ status: "canceled" })))).toHaveProperty("error");
    expect(await startSubscriptionMethodUpdate(token(), "https://p.test", as(fake({ retrieveFails: true })))).toHaveProperty("error");
  });
});

describe("saving the new method: process safeguards", () => {
  const html = () => (ghl.send.mock.calls.map((c) => c[0] as { type: string; html?: string }).find((m) => m.type === "Email")!.html ?? "");

  it("tells an emailed-invoice account that nothing becomes automatic", async () => {
    await onSubscriptionMethodSaved(si(), as(fake({ collection: "send_invoice" })));
    expect(html()).toContain("still be emailed");
    expect(html()).not.toContain("next payment");
  });

  it("an autopay account is told the method is used for its next payment", async () => {
    await onSubscriptionMethodSaved(si(), as(fake()));
    expect(html()).toContain("next payment");
  });

  it("flags a fixed card-fee line for review when a bank account replaces a card, and not otherwise", async () => {
    await onSubscriptionMethodSaved(si(), as(fake({ fixedFee: true })));
    expect(await db.auditLog.count({ where: { action: "subscription_fixed_fee_review" } })).toBe(1);
    await db.auditLog.deleteMany({});
    await onSubscriptionMethodSaved(si(), as(fake()));
    expect(await db.auditLog.count({ where: { action: "subscription_fixed_fee_review" } })).toBe(0);
  });
});

describe("saving the new method", () => {
  it("sets it on that one subscription only, never the customer's default, and confirms to the client", async () => {
    const f = fake();
    await onSubscriptionMethodSaved(si(), as(f));
    expect(f.subscriptions.update).toHaveBeenCalledTimes(1);
    expect(f.subscriptions.update.mock.calls[0][0]).toBe(SUB);
    expect(f.subscriptions.update.mock.calls[0][1]).toEqual({ default_payment_method: "pm_new" });
    expect(f.customers.update).not.toHaveBeenCalled();
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "subscription_method_updated" } });
    expect(audit.entityId).toBe("c1");
    const mail = ghl.send.mock.calls.map((c) => c[0] as { type: string; html?: string });
    expect(mail.find((m) => m.type === "Email")!.html).toContain("bank account ending 6789");
    expect(mail.find((m) => m.type === "Email")!.html).toContain("Acme Roofing");
  });

  it("works for an account with no client record (audit only, no notice)", async () => {
    await db.client.update({ where: { id: "c1" }, data: { stripeSubscriptionId: null } });
    const f = fake();
    await onSubscriptionMethodSaved(si(), as(f));
    expect(f.subscriptions.update).toHaveBeenCalledTimes(1);
    expect((await db.auditLog.findFirstOrThrow({ where: { action: "subscription_method_updated" } })).entity).toBe("Subscription");
    expect(ghl.send).not.toHaveBeenCalled();
  });

  it("does nothing when the method saved belongs to a different customer, or the subscription ended", async () => {
    const a = fake({ siCustomer: "cus_other" });
    await onSubscriptionMethodSaved(si(), as(a));
    expect(a.subscriptions.update).not.toHaveBeenCalled();
    const b = fake({ status: "canceled" });
    await onSubscriptionMethodSaved(si(), as(b));
    expect(b.subscriptions.update).not.toHaveBeenCalled();
    expect(await db.auditLog.count({ where: { action: "subscription_method_update_skipped" } })).toBe(2);
  });

  it("flags for review, and sends no confirmation, when Stripe does not keep the new method", async () => {
    await onSubscriptionMethodSaved(si(), as(fake({ kept: false })));
    expect(await db.auditLog.count({ where: { action: "subscription_method_update_needs_review" } })).toBe(1);
    expect(ghl.send).not.toHaveBeenCalled();
  });

  it("leaves a subscription alone that already uses the new method", async () => {
    const f = fake({ current: "pm_new" });
    await onSubscriptionMethodSaved(si(), as(f));
    expect(f.subscriptions.update).not.toHaveBeenCalled();
  });

  it("is run by the webhook for this kind of setup only", async () => {
    const dep = vi.fn(async () => {});
    const ev = (kind: string) => ({ id: `evt_${kind}`, type: "setup_intent.succeeded", data: { object: { id: "seti_1", metadata: { kind, subscriptionId: SUB } } } }) as unknown as Stripe.Event;
    await handleStripeEvent(ev("SUBSCRIPTION_PAYMENT_UPDATE"), { onSubscriptionMethodSaved: dep } as never);
    await handleStripeEvent(ev("SOMETHING_ELSE"), { onSubscriptionMethodSaved: dep } as never);
    expect(dep).toHaveBeenCalledTimes(1);
  });
});
