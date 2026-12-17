import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { retryInvoiceNow } from "@/billing/retryInvoice";
import { resetDb } from "../helpers/db";

const stripe = {
  invoices: {
    retrieve: vi.fn(async (id: string) => ({ id, status: "open", customer: "cus_R", amount_remaining: 65000 })),
    pay: vi.fn(async (id: string, _p?: unknown, _o?: unknown) => ({ id, status: "paid" })),
  },
  customers: { retrieve: vi.fn(async (_id: string) => ({ id: "cus_R", deleted: false, invoice_settings: { default_payment_method: "pm_1" } })) },
};
const s = stripe as unknown as Stripe;
let clientId = "";
let invId = "";

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  clientId = (await db.client.create({ data: { name: "Stand In Co", email: "s@x.co", stripeCustomerId: "cus_R", stripeSubscriptionId: "sub_gone", status: "PAST_DUE", endedAt: new Date("2026-12-04T05:00:00Z") } })).id;
  const at = new Date("2026-12-01T13:54:00Z");
  invId = (await db.invoice.create({ data: { stripeInvoiceId: "in_open", clientId, stripeSubscriptionId: "sub_gone", status: "open", kind: "SUBSCRIPTION", subtotalCents: 65000, totalCents: 65000, periodStart: at, periodEnd: at, firstFailedAt: at } })).id;
});

describe("retry an unpaid bill", () => {
  it("charges the saved payment method, even for a client whose subscription was cancelled, and audits it", async () => {
    const r = await retryInvoiceNow(invId, null, s);
    expect(r).toEqual({ ok: true, outcome: "paid", amountCents: 65000 });
    expect(stripe.invoices.pay).toHaveBeenCalledWith("in_open", { payment_method: "pm_1", off_session: true }, expect.objectContaining({ idempotencyKey: expect.stringContaining("bc-retry-pay-in_open") }));
    expect(await db.auditLog.count({ where: { action: "invoice_retry_charged" } })).toBe(1);
  });

  it("reports a bank payment that is still processing", async () => {
    stripe.invoices.pay.mockResolvedValueOnce({ id: "in_open", status: "open" });
    expect(await retryInvoiceNow(invId, null, s)).toMatchObject({ ok: true, outcome: "processing" });
  });

  it("refuses when already paid at Stripe, already processing, not a monthly bill, or no saved method", async () => {
    stripe.invoices.retrieve.mockResolvedValueOnce({ id: "in_open", status: "paid", customer: "cus_R", amount_remaining: 0 });
    expect(await retryInvoiceNow(invId, null, s)).toMatchObject({ ok: false, error: expect.stringMatching(/paid/) });

    stripe.customers.retrieve.mockResolvedValueOnce({ id: "cus_R", deleted: false, invoice_settings: { default_payment_method: null } } as never);
    expect(await retryInvoiceNow(invId, null, s)).toMatchObject({ ok: false, error: expect.stringMatching(/no saved payment method/) });

    await db.invoice.update({ where: { id: invId }, data: { processingSince: new Date() } });
    expect(await retryInvoiceNow(invId, null, s)).toMatchObject({ ok: false, error: expect.stringMatching(/already on its way/) });

    await db.invoice.update({ where: { id: invId }, data: { processingSince: null, kind: "ONBOARDING" } });
    expect(await retryInvoiceNow(invId, null, s)).toMatchObject({ ok: false, error: expect.stringMatching(/monthly/) });
    expect(stripe.invoices.pay).not.toHaveBeenCalled();
  });

  it("refuses a bill that belongs to another Stripe customer", async () => {
    stripe.invoices.retrieve.mockResolvedValueOnce({ id: "in_open", status: "open", customer: "cus_OTHER", amount_remaining: 65000 });
    expect(await retryInvoiceNow(invId, null, s)).toMatchObject({ ok: false, error: expect.stringMatching(/different Stripe customer/) });
    expect(stripe.invoices.pay).not.toHaveBeenCalled();
  });

  it("passes on Stripe's decline message and audits the failure", async () => {
    stripe.invoices.pay.mockRejectedValueOnce(new Error("Your card was declined."));
    expect(await retryInvoiceNow(invId, null, s)).toMatchObject({ ok: false, error: expect.stringMatching(/declined/) });
    expect(await db.auditLog.count({ where: { action: "invoice_retry_failed" } })).toBe(1);
  });
});
