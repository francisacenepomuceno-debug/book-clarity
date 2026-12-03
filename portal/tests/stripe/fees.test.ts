import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { getPaidMethod } from "@/stripe/deps";
import { fillStripeFees } from "@/stripe/fees";
import { resetDb } from "../helpers/db";

const charge = (fee: number | null, type = "card") => ({ id: "ch_1", payment_method_details: { type, card: { funding: "credit" } }, balance_transaction: fee === null ? null : { id: "txn_1", fee } });
const stripeWith = (fee: number | null) => ({
  invoices: { retrieve: vi.fn(async (id: string) => ({ id })) },
  invoicePayments: { list: vi.fn(async () => ({ data: [{ payment: { payment_intent: { latest_charge: charge(fee) } } }] })) },
}) as unknown as Stripe;

beforeEach(async () => { await resetDb(); });

describe("Stripe processing fees", () => {
  it("reads the fee from the charge's balance transaction", async () => {
    const m = await getPaidMethod({ id: "in_1" } as Stripe.Invoice, stripeWith(1480));
    expect(m).toMatchObject({ type: "card", feeCents: 1480 });
    expect((await getPaidMethod({ id: "in_1" } as Stripe.Invoice, stripeWith(null)))?.feeCents).toBeNull();
  });

  it("fills missing fees on paid invoices and Stripe-paid ACE batches, once", async () => {
    const c = await db.client.create({ data: { name: "Acme" } });
    const base = { clientId: c.id, status: "paid", kind: "SUBSCRIPTION" as const, subtotalCents: 50000, totalCents: 50000, amountPaidCents: 50000, paidAt: new Date("2026-11-06T12:00:00Z"), periodStart: new Date("2026-11-01T12:00:00Z"), periodEnd: new Date("2026-12-01T12:00:00Z") };
    await db.invoice.create({ data: { ...base, stripeInvoiceId: "in_a", paymentMethodType: "card" } });
    await db.invoice.create({ data: { ...base, stripeInvoiceId: "in_b", paymentMethodType: "card", stripeFeeCents: 99 } });
    await db.invoice.create({ data: { ...base, stripeInvoiceId: "in_c", paymentMethodType: "outside" } });
    await db.aceBatch.create({ data: { purchasedAt: new Date("2026-11-01T12:00:00Z"), totalCents: 100000, paidAt: new Date("2026-11-07T12:00:00Z"), paidVia: "STRIPE", stripeInvoiceId: "in_ace", createdById: "u" } });
    const r = await fillStripeFees(50, stripeWith(250));
    expect(r).toEqual({ checked: 2, filled: 2, failed: 0 });
    expect((await db.invoice.findUnique({ where: { stripeInvoiceId: "in_a" } }))!.stripeFeeCents).toBe(250);
    expect((await db.invoice.findUnique({ where: { stripeInvoiceId: "in_b" } }))!.stripeFeeCents).toBe(99);
    expect((await db.invoice.findUnique({ where: { stripeInvoiceId: "in_c" } }))!.stripeFeeCents).toBeNull();
    expect((await db.aceBatch.findFirst())!.stripeFeeCents).toBe(250);
    expect(await fillStripeFees(50, stripeWith(250))).toEqual({ checked: 0, filled: 0, failed: 0 });
  });

  it("a payment whose fee is not available yet stays empty and is counted as failed only on errors", async () => {
    const c = await db.client.create({ data: { name: "Acme" } });
    await db.invoice.create({ data: { clientId: c.id, stripeInvoiceId: "in_d", status: "paid", kind: "SUBSCRIPTION", subtotalCents: 1, totalCents: 1, amountPaidCents: 1, paymentMethodType: "us_bank_account", periodStart: new Date(), periodEnd: new Date() } });
    expect(await fillStripeFees(50, stripeWith(null))).toEqual({ checked: 1, filled: 0, failed: 0 });
  });
});
