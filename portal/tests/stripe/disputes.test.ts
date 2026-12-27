import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { handleStripeEvent, HANDLED_EVENT_TYPES, type WebhookDeps } from "@/stripe/webhook";
import { recordPaymentCommission, recordRefundClawback } from "@/commissions/engine";
import { parsePeriod } from "@/domain/periods";
import { revenue } from "@/reports/queries";
import { resetDb } from "../helpers/db";
import { event } from "./fixtures";

const ghl = vi.hoisted(() => ({ upsert: vi.fn(), send: vi.fn() }));
vi.mock("@/ghl/client", () => ({ ghlConfigured: () => true, ghlUpsertContact: ghl.upsert, ghlSendMessage: ghl.send, ghlEnsureContactEmail: vi.fn(), GhlError: class extends Error {} }));

const deps = (over: Partial<WebhookDeps> = {}): WebhookDeps => ({
  getPaidMethod: vi.fn(async () => null),
  getPaymentMethodFunding: vi.fn(async () => "credit"),
  onInvoiceCreated: vi.fn(async () => {}),
  onInvoicePaid: vi.fn(async () => {}),
  getInvoiceIdForDispute: vi.fn(async () => "in_1"),
  // The real commission engine, as in production.
  onRefund: async (invoiceRowId, refund) => { await recordRefundClawback(invoiceRowId, { refundKey: refund.refundKey, packageCents: refund.packageCents, at: new Date("2026-12-20T15:00:00Z") }); },
  ...over,
});

const dispute = (over: Partial<Record<string, unknown>> = {}) => ({
  id: "dp_1", object: "dispute", charge: "ch_1", payment_intent: "pi_1", amount: 82400, reason: "fraudulent", status: "needs_response",
  created: Math.floor(new Date("2026-12-18T15:00:00Z").getTime() / 1000), evidence_details: { due_by: Math.floor(new Date("2026-12-30T04:59:59Z").getTime() / 1000) },
  ...over,
});

let clientId = "";
let jose = "";
let invoiceId = "";
beforeEach(async () => {
  await resetDb();
  await db.user.create({ data: { id: "o1", email: "owner@bc.test", name: "Owner One", role: "OWNER" } });
  await db.user.create({ data: { id: "s1", email: "super@bc.test", name: "Super Admin", role: "SUPER_ADMIN" } });
  await db.user.create({ data: { id: "a1", email: "admin@bc.test", name: "An Admin", role: "ADMIN" } });
  clientId = (await db.client.create({ data: { name: "Acme", companyName: "Acme Roofing LLC", stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1", status: "CURRENT" } })).id;
  jose = (await db.executive.create({ data: { name: "Jose" } })).id;
  await db.commissionShare.create({ data: { clientId, executiveId: jose, rateBp: 1000, effectiveFrom: new Date("2026-01-01"), createdById: "u" } });
  // $800 package + $24 card fee, paid Nov 15; the commission is 10% of $800.
  invoiceId = (await db.invoice.create({
    data: { stripeInvoiceId: "in_1", clientId, status: "paid", kind: "SUBSCRIPTION", subtotalCents: 80000, totalCents: 82400, cardFeeCents: 2400, amountPaidCents: 82400, paidAt: new Date("2026-11-15T15:00:00Z"), periodStart: new Date("2026-11-15T15:00:00Z"), periodEnd: new Date("2026-12-15T15:00:00Z") },
  })).id;
  await recordPaymentCommission(invoiceId);
  ghl.upsert.mockReset().mockResolvedValue("ct");
  ghl.send.mockReset().mockResolvedValue("m");
});

const clawbacks = () => db.commissionEntry.findMany({ where: { kind: "CLAWBACK" } });

describe("charge.dispute.created", () => {
  it("is handled, so the Stripe endpoint must be subscribed to both dispute events", () => {
    expect(HANDLED_EVENT_TYPES).toEqual(expect.arrayContaining(["charge.dispute.created", "charge.dispute.closed"]));
  });

  it("records the chargeback and emails Owners and the Super Admin (not Admins) with the respond-by date, leaving commission alone", async () => {
    expect(await handleStripeEvent(event("charge.dispute.created", dispute()), deps())).toBe("processed");
    expect(await db.dispute.findUniqueOrThrow({ where: { stripeDisputeId: "dp_1" } })).toMatchObject({ invoiceId, clientId, amountCents: 82400, reason: "fraudulent", status: "needs_response", closedAt: null, lostAppliedAt: null });
    const mails = ghl.send.mock.calls.map((c) => c[0] as { emailTo?: string; subject: string; html: string });
    expect(mails.map((m) => m.emailTo).sort()).toEqual(["owner@bc.test", "super@bc.test"]);
    expect(mails[0].subject).toBe("Chargeback: Acme Roofing LLC disputed $824.00");
    expect(mails[0].html).toContain("Dec 29, 2026");
    expect(mails[0].html).toContain("https://dashboard.stripe.com/disputes/dp_1");
    expect(await clawbacks()).toHaveLength(0);
    expect((await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).disputeLostCents).toBe(0);
  });

  it("alerts even while client notices are off, and a repeat delivery sends nothing more", async () => {
    await db.setting.update({ where: { key: "launch" }, data: { value: { noticesOn: false, checks: {} } } });
    await handleStripeEvent(event("charge.dispute.created", dispute(), "evt_a"), deps());
    expect(ghl.send).toHaveBeenCalledTimes(2);
    await handleStripeEvent(event("charge.dispute.created", dispute(), "evt_b"), deps());
    expect(ghl.send).toHaveBeenCalledTimes(2);
    expect(await db.dispute.count()).toBe(1);
  });

  it("still records and alerts when the payment is not a portal invoice", async () => {
    await handleStripeEvent(event("charge.dispute.created", dispute()), deps({ getInvoiceIdForDispute: vi.fn(async () => null) }));
    expect(await db.dispute.findUniqueOrThrow({ where: { stripeDisputeId: "dp_1" } })).toMatchObject({ invoiceId: null, clientId: null });
    expect((ghl.send.mock.calls[0][0] as { subject: string }).subject).toBe("Chargeback: a client disputed $824.00");
  });
});

describe("charge.dispute.closed", () => {
  it("lost: claws back the commission, counts the money as lost once, and says so", async () => {
    await handleStripeEvent(event("charge.dispute.created", dispute()), deps());
    ghl.send.mockClear();
    expect(await handleStripeEvent(event("charge.dispute.closed", dispute({ status: "lost" })), deps())).toBe("processed");
    // Earned 10% of $800 = $80; the whole payment was lost, so all of it is taken back.
    expect((await clawbacks()).map((e) => [e.executiveId, e.amountCents, e.refundKey])).toEqual([[jose, -8000, "dispute:dp_1"]]);
    expect(await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({ disputeLostCents: 82400, refundedPackageCents: 80000, refundedCents: 0 });
    expect(await db.dispute.findUniqueOrThrow({ where: { stripeDisputeId: "dp_1" } })).toMatchObject({ status: "lost", lostAppliedAt: expect.any(Date), closedAt: expect.any(Date) });
    const mails = ghl.send.mock.calls.map((c) => c[0] as { subject: string; html: string });
    expect(mails).toHaveLength(2);
    expect(mails[0].subject).toBe("Chargeback lost: $824.00 was taken");
    expect(mails[0].html).toContain("taken back");

    // The same ruling delivered again changes nothing.
    await handleStripeEvent(event("charge.dispute.closed", dispute({ status: "lost" })), deps());
    expect(await clawbacks()).toHaveLength(1);
    expect((await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).disputeLostCents).toBe(82400);
    expect(ghl.send).toHaveBeenCalledTimes(2);
  });

  it("lost on part of a payment: only that share of the commission goes back", async () => {
    await handleStripeEvent(event("charge.dispute.closed", dispute({ status: "lost", amount: 41200 })), deps());
    expect((await clawbacks()).map((e) => e.amountCents)).toEqual([-4000]);
    expect(await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({ disputeLostCents: 41200, refundedPackageCents: 40000 });
  });

  it("a failed clawback is retried: nothing is marked applied until it worked", async () => {
    const failing = deps({ onRefund: vi.fn(async () => { throw new Error("db down"); }) });
    await expect(handleStripeEvent(event("charge.dispute.closed", dispute({ status: "lost" }), "evt_1"), failing)).rejects.toThrow("db down");
    expect((await db.dispute.findUniqueOrThrow({ where: { stripeDisputeId: "dp_1" } })).lostAppliedAt).toBeNull();
    expect((await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).disputeLostCents).toBe(0);
    // Stripe's retry (the event was un-recorded) now works.
    expect(await handleStripeEvent(event("charge.dispute.closed", dispute({ status: "lost" }), "evt_1"), deps())).toBe("processed");
    expect(await clawbacks()).toHaveLength(1);
  });

  it("won: nothing is taken back and the Owners are told the money returned", async () => {
    await handleStripeEvent(event("charge.dispute.closed", dispute({ status: "won" })), deps());
    expect(await clawbacks()).toHaveLength(0);
    expect(await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({ disputeLostCents: 0, refundedPackageCents: 0 });
    expect((ghl.send.mock.calls[0][0] as { subject: string }).subject).toBe("Chargeback won: $824.00 came back");
  });

  it("a dispute closed because the payment was refunded changes nothing and sends nothing", async () => {
    await handleStripeEvent(event("charge.dispute.closed", dispute({ status: "charge_refunded" })), deps());
    expect(await clawbacks()).toHaveLength(0);
    expect(ghl.send).not.toHaveBeenCalled();
  });

  it("lost with no portal invoice: recorded, alerted with a check-by-hand note, no commission changed", async () => {
    await handleStripeEvent(event("charge.dispute.closed", dispute({ status: "lost" })), deps({ getInvoiceIdForDispute: vi.fn(async () => null) }));
    expect(await clawbacks()).toHaveLength(0);
    expect((ghl.send.mock.calls[0][0] as { html: string }).html).toContain("not linked to a portal invoice");
  });
});

describe("reports", () => {
  it("a lost chargeback counts like a refund in revenue", async () => {
    const nov = parsePeriod("month", "2026-11", "America/New_York");
    expect((await revenue(nov)).types.refundsCents).toBe(0);
    await handleStripeEvent(event("charge.dispute.closed", dispute({ status: "lost" })), deps());
    const r = await revenue(nov);
    expect(r.types.refundsCents).toBe(-82400);
  });
});
