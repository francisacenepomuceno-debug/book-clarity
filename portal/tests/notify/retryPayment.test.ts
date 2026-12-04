import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { retryPaymentLink, onRetrySetupSucceeded, startRetryPayment } from "@/notify/retryPayment";
import { onPaymentFailedNotice } from "@/notify/payments";
import { templates } from "@/notify/templates";
import { resetDb } from "../helpers/db";

function fakeStripe(over: { pay?: () => Promise<{ status: string }>; invoiceStatus?: string } = {}) {
  return {
    checkout: { sessions: { create: vi.fn(async (_p: Record<string, unknown>) => ({ id: "cs_1", url: "https://checkout.stripe.test/cs_1" })) } },
    setupIntents: { retrieve: vi.fn(async () => ({ id: "seti_1", customer: "cus_1", payment_method: { id: "pm_new", type: "card" } })) },
    customers: { update: vi.fn(async () => ({})) },
    subscriptions: {
      list: vi.fn(async () => ({ data: [{ id: "sub_1", default_payment_method: "pm_old" }, { id: "sub_2", default_payment_method: "pm_new" }] })),
      update: vi.fn(async () => ({})),
    },
    invoices: {
      retrieve: vi.fn(async () => ({ id: "in_1", status: over.invoiceStatus ?? "open" })),
      pay: vi.fn(over.pay ?? (async () => ({ status: "paid" }))),
    },
  };
}
const as = (f: unknown) => f as unknown as Stripe;

let clientId = "";
let rowId = "";

beforeEach(async () => {
  await resetDb();
  const c = await db.client.create({ data: { name: "Acme LLC", email: "acme@x.co", status: "CURRENT", stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1" } });
  clientId = c.id;
  const inv = await db.invoice.create({
    data: {
      stripeInvoiceId: "in_1", clientId, stripeSubscriptionId: "sub_1", status: "open", subtotalCents: 65000, totalCents: 65000, kind: "SUBSCRIPTION",
      periodStart: new Date("2026-11-01"), periodEnd: new Date("2026-12-01"), firstFailedAt: new Date(),
    },
  });
  rowId = inv.id;
});

const token = () => retryPaymentLink(rowId, "https://p.test").split("/pay/retry/")[1];
const si = { id: "seti_1", metadata: { kind: "RETRY_PAYMENT_SETUP", invoiceRowId: "" } } as unknown as Stripe.SetupIntent;

describe("failed payment: pay the invoice with a new method", () => {
  it("the day-0 notice is professional and links to the pay-with-new-method page", async () => {
    await onPaymentFailedNotice(rowId);
    expect(await db.notification.count({ where: { clientId, key: `failed:${rowId}:0` } })).toBe(1);
    const t = templates.paymentFailed({ name: "Acme LLC", amount: "$650.00", day: 0, updateUrl: retryPaymentLink(rowId, "https://p.test"), period: "Nov 1, 2026 – Dec 1, 2026" });
    expect(t.subject).toBe("Action needed: your Book Clarity payment was unsuccessful");
    expect(t.html).toContain("Nov 1, 2026 – Dec 1, 2026");
    expect(t.html).toContain("/pay/retry/");
    expect(t.html).toMatch(/automatic monthly payments/);
  });

  it("opens a Stripe page that saves a new method, and refuses bad, paid or ended invoices", async () => {
    const f = fakeStripe();
    const r = await startRetryPayment(token(), "https://p.test", as(f));
    expect(r).toEqual({ url: "https://checkout.stripe.test/cs_1" });
    expect(f.checkout.sessions.create.mock.calls[0][0]).toMatchObject({ mode: "setup", customer: "cus_1", setup_intent_data: { metadata: { kind: "RETRY_PAYMENT_SETUP", invoiceRowId: rowId } } });
    expect("error" in (await startRetryPayment("bad.token", "https://p.test", as(f)))).toBe(true);
    await db.invoice.update({ where: { id: rowId }, data: { status: "paid" } });
    expect(await startRetryPayment(token(), "https://p.test", as(f))).toEqual({ error: "This invoice has already been paid. Thank you!" });
    await db.invoice.update({ where: { id: rowId }, data: { status: "open" } });
    await db.client.update({ where: { id: clientId }, data: { endedAt: new Date(Date.now() - 1000) } });
    expect("error" in (await startRetryPayment(token(), "https://p.test", as(f)))).toBe(true);
  });

  it("makes the new method the autopay method and bills the unpaid invoice with it", async () => {
    const f = fakeStripe();
    await onRetrySetupSucceeded({ ...si, metadata: { kind: "RETRY_PAYMENT_SETUP", invoiceRowId: rowId } } as Stripe.SetupIntent, as(f));
    expect(f.customers.update).toHaveBeenCalledWith("cus_1", { invoice_settings: { default_payment_method: "pm_new" } });
    expect(f.subscriptions.update).toHaveBeenCalledTimes(1); // sub_2 already uses it
    expect(f.subscriptions.update).toHaveBeenCalledWith("sub_1", { default_payment_method: "pm_new" });
    expect(f.invoices.pay).toHaveBeenCalledWith("in_1", { payment_method: "pm_new" }, { idempotencyKey: "bc-retry-pay-seti_1" });
    expect(await db.notification.count({ where: { key: "retry-method-saved:seti_1" } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "payment_method_replaced_after_failure" } })).toBe(1);
  });

  it("keeps the new method as autopay even if the new payment is declined, and offers another try", async () => {
    const f = fakeStripe({ pay: async () => { throw new Error("Your card was declined."); } });
    await onRetrySetupSucceeded({ ...si, metadata: { kind: "RETRY_PAYMENT_SETUP", invoiceRowId: rowId } } as Stripe.SetupIntent, as(f));
    expect(f.customers.update).toHaveBeenCalled();
    expect(await db.auditLog.count({ where: { action: "retry_payment_declined" } })).toBe(1);
    expect(await db.notification.count({ where: { key: "retry-method-saved:seti_1" } })).toBe(1);
  });

  it("does not charge an invoice that was settled in the meantime", async () => {
    const f = fakeStripe({ invoiceStatus: "paid" });
    await onRetrySetupSucceeded({ ...si, metadata: { kind: "RETRY_PAYMENT_SETUP", invoiceRowId: rowId } } as Stripe.SetupIntent, as(f));
    expect(f.invoices.pay).not.toHaveBeenCalled();
    expect(f.customers.update).toHaveBeenCalled();
  });
});
