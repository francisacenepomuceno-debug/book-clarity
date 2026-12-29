import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { refundInvoiceNow } from "@/billing/refundInvoice";
import { resetDb } from "../helpers/db";

const charge = { id: "ch_1", paid: true, disputed: false, amount: 97850, amount_refunded: 0 };
const stripe = {
  invoices: { retrieve: vi.fn(async (id: string) => ({ id, status: "paid", amount_paid: 97850, customer: "cus_R" })) },
  invoicePayments: { list: vi.fn(async () => ({ data: [{ payment: { type: "payment_intent", payment_intent: "pi_1" } }] })) },
  paymentIntents: { retrieve: vi.fn(async (_id: string, _o?: unknown) => ({ id: "pi_1", latest_charge: { ...charge } })) },
  refunds: { create: vi.fn(async (p: { amount: number }, _o?: unknown) => ({ id: "re_1", amount: p.amount, status: "succeeded" })) },
};
const s = stripe as unknown as Stripe;
let clientId = "";

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  clientId = (await db.client.create({ data: { name: "Stand In Co", email: "s@x.co", stripeCustomerId: "cus_R", stripeSubscriptionId: "sub_1", status: "CURRENT" } })).id;
  const at = new Date("2026-12-24T13:00:00Z");
  await db.invoice.create({ data: { stripeInvoiceId: "in_paid", clientId, stripeSubscriptionId: "sub_1", status: "paid", kind: "SUBSCRIPTION", subtotalCents: 97850, totalCents: 97850, amountPaidCents: 97850, periodStart: at, periodEnd: at } });
});

describe("refund a paid bill in full", () => {
  it("refunds everything the payment still holds, once, and audits it", async () => {
    const r = await refundInvoiceNow("in_paid", null, s);
    expect(r).toEqual({ ok: true, refundId: "re_1", amountCents: 97850 });
    expect(stripe.refunds.create).toHaveBeenCalledWith(
      expect.objectContaining({ charge: "ch_1", amount: 97850, reason: "requested_by_customer" }),
      { idempotencyKey: "bc-refund-ch_1-0" },
    );
    expect(await db.auditLog.count({ where: { action: "invoice_refunded" } })).toBe(1);
  });

  it("refunds only what is left after an earlier partial refund", async () => {
    stripe.paymentIntents.retrieve.mockResolvedValueOnce({ id: "pi_1", latest_charge: { ...charge, amount_refunded: 20000 } });
    expect(await refundInvoiceNow("in_paid", null, s)).toMatchObject({ ok: true, amountCents: 77850 });
  });

  it("refuses an already fully refunded payment, a dispute, an unpaid or other customer's bill, and a bill paid outside Stripe", async () => {
    stripe.paymentIntents.retrieve.mockResolvedValueOnce({ id: "pi_1", latest_charge: { ...charge, amount_refunded: 97850 } });
    expect(await refundInvoiceNow("in_paid", null, s)).toMatchObject({ ok: false, error: expect.stringContaining("already been refunded") });
    stripe.paymentIntents.retrieve.mockResolvedValueOnce({ id: "pi_1", latest_charge: { ...charge, disputed: true } });
    expect(await refundInvoiceNow("in_paid", null, s)).toMatchObject({ ok: false, error: expect.stringContaining("chargeback") });
    stripe.invoices.retrieve.mockResolvedValueOnce({ id: "in_paid", status: "open", amount_paid: 0, customer: "cus_R" });
    expect(await refundInvoiceNow("in_paid", null, s)).toMatchObject({ ok: false });
    stripe.invoices.retrieve.mockResolvedValueOnce({ id: "in_paid", status: "paid", amount_paid: 97850, customer: "cus_OTHER" });
    expect(await refundInvoiceNow("in_paid", null, s)).toMatchObject({ ok: false, error: expect.stringContaining("different Stripe customer") });
    stripe.invoicePayments.list.mockResolvedValueOnce({ data: [] });
    expect(await refundInvoiceNow("in_paid", null, s)).toMatchObject({ ok: false, error: expect.stringContaining("outside Stripe") });
    expect(await refundInvoiceNow("in_unknown", null, s)).toMatchObject({ ok: false, error: "Invoice not found." });
    expect(stripe.refunds.create).not.toHaveBeenCalled();
  });

  it("refunds everything except the card fee when asked, and states the package amount it returns", async () => {
    await db.invoice.update({ where: { stripeInvoiceId: "in_paid" }, data: { cardFeeCents: 2850 } });
    const r = await refundInvoiceNow("in_paid", null, s, { keepFee: true });
    expect(r).toEqual({ ok: true, refundId: "re_1", amountCents: 95000 });
    expect(stripe.refunds.create).toHaveBeenCalledWith(
      expect.objectContaining({ charge: "ch_1", amount: 95000, metadata: expect.objectContaining({ bc_package_cents: "95000", bc_fee_kept: "2850" }) }),
      { idempotencyKey: "bc-refund-ch_1-0-nofee" },
    );
  });

  it("won't leave the fee out when the bill has none, or when part of it was refunded already", async () => {
    expect(await refundInvoiceNow("in_paid", null, s, { keepFee: true })).toMatchObject({ ok: false, error: expect.stringContaining("no card fee") });
    await db.invoice.update({ where: { stripeInvoiceId: "in_paid" }, data: { cardFeeCents: 2850 } });
    stripe.paymentIntents.retrieve.mockResolvedValueOnce({ id: "pi_1", latest_charge: { ...charge, amount_refunded: 2850 } });
    expect(await refundInvoiceNow("in_paid", null, s, { keepFee: true })).toMatchObject({ ok: false, error: expect.stringContaining("already refunded") });
    expect(stripe.refunds.create).not.toHaveBeenCalled();
  });

  it("reports a Stripe failure and audits it", async () => {
    stripe.refunds.create.mockRejectedValueOnce(new Error("insufficient balance"));
    expect(await refundInvoiceNow("in_paid", null, s)).toMatchObject({ ok: false, error: expect.stringContaining("insufficient balance") });
    expect(await db.auditLog.count({ where: { action: "invoice_refund_failed" } })).toBe(1);
  });
});
