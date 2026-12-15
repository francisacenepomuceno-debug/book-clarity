import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { syncOpenInvoices } from "@/billing/invoiceSync";
import { resetDb } from "../helpers/db";

const ts = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
const live = (id: string, status: string) => ({
  id, status, customer: "cus_J", subscription: "sub_J", subtotal: 35000, total: 35000, amount_paid: status === "paid" ? 35000 : 0,
  period_start: ts("2026-10-21T12:00:00Z"), period_end: ts("2026-11-21T12:00:00Z"), created: ts("2026-10-21T12:00:00Z"), due_date: ts("2026-11-04T12:00:00Z"),
  status_transitions: { paid_at: status === "paid" ? ts("2026-10-20T16:00:00Z") : null }, lines: { data: [] }, metadata: {},
});
const stripe = {
  invoices: { retrieve: vi.fn(), list: vi.fn() as ReturnType<typeof vi.fn> },
  invoicePayments: { list: vi.fn(async () => ({ data: [] })) },
};
const s = stripe as unknown as Stripe;

let clientId = "";
const row = (id: string) =>
  db.invoice.create({ data: { stripeInvoiceId: id, clientId, stripeSubscriptionId: "sub_J", status: "open", kind: "SUBSCRIPTION", subtotalCents: 35000, totalCents: 35000, periodStart: new Date("2026-10-21T12:00:00Z"), periodEnd: new Date("2026-11-21T12:00:00Z"), billedAt: new Date("2026-10-21T12:00:00Z"), dueAt: new Date("2026-11-04T12:00:00Z") } });

beforeEach(async () => {
  await resetDb();
  stripe.invoices.retrieve.mockReset();
  stripe.invoices.list.mockReset();
  stripe.invoices.list.mockImplementation(() => (async function* () {})());
  clientId = (await db.client.create({ data: { name: "James Mansingh", email: "j@x.co", stripeCustomerId: "cus_J", stripeSubscriptionId: "sub_J", status: "PAST_DUE" } })).id;
});

describe("syncOpenInvoices", () => {
  it("closes portal bills that Stripe already shows as paid or void, leaves real open ones, and survives a Stripe error", async () => {
    const a = await row("in_paid");
    const b = await row("in_void");
    const c = await row("in_open");
    const d = await row("in_err");
    stripe.invoices.retrieve.mockImplementation(async (id: string) => {
      if (id === "in_paid") return live(id, "paid");
      if (id === "in_void") return live(id, "void");
      if (id === "in_open") return live(id, "open");
      throw new Error("boom");
    });
    expect(await syncOpenInvoices(s)).toEqual({ checked: 4, updated: 2, failed: 1, pending: 0 });
    expect(await db.invoice.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ status: "paid", amountPaidCents: 35000 });
    expect((await db.invoice.findUniqueOrThrow({ where: { id: a.id } })).paidAt?.toISOString()).toBe("2026-10-20T16:00:00.000Z");
    expect((await db.invoice.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("void");
    expect((await db.invoice.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("open");
    expect((await db.invoice.findUniqueOrThrow({ where: { id: d.id } })).status).toBe("open");
    // Nothing left to do for the two that were fixed.
    stripe.invoices.retrieve.mockClear();
    await syncOpenInvoices(s);
    expect(stripe.invoices.retrieve).toHaveBeenCalledTimes(2);
  });

  it("marks an open bill as pending when Stripe is processing a bank payment, and clears the hold when it no longer is", async () => {
    const a = await row("in_ach");
    stripe.invoices.retrieve.mockImplementation(async (id: string) => live(id, "open"));
    stripe.invoicePayments.list.mockResolvedValueOnce({ data: [{ payment: { payment_intent: { status: "processing" } } }] } as never);
    const r = await syncOpenInvoices(s);
    expect(r.pending).toBe(1);
    expect((await db.invoice.findUniqueOrThrow({ where: { id: a.id } })).processingSince).not.toBeNull();
    // Next run: the debit failed and went back to requiring a payment method.
    stripe.invoicePayments.list.mockResolvedValueOnce({ data: [{ payment: { payment_intent: { status: "requires_payment_method" } } }] } as never);
    expect((await syncOpenInvoices(s)).pending).toBe(0);
    expect((await db.invoice.findUniqueOrThrow({ where: { id: a.id } })).processingSince).toBeNull();
  });

  it("adds recently paid bills the portal never received, once, and leaves ones it already has as paid", async () => {
    await db.invoice.create({ data: { stripeInvoiceId: "in_have", clientId, stripeSubscriptionId: "sub_J", status: "paid", kind: "SUBSCRIPTION", subtotalCents: 35000, totalCents: 35000, amountPaidCents: 35000, paidAt: new Date("2026-11-03T15:00:00Z"), periodStart: new Date("2026-10-21T12:00:00Z"), periodEnd: new Date("2026-11-21T12:00:00Z"), billedAt: new Date("2026-10-21T12:00:00Z") } });
    stripe.invoices.list.mockImplementation(() => (async function* (): AsyncGenerator<unknown> { yield live("in_missing", "paid"); yield live("in_have", "paid"); yield { ...live("in_onetime", "paid"), subscription: null }; })());
    const r = await syncOpenInvoices(s);
    expect(r.updated).toBe(1);
    expect(await db.invoice.findUniqueOrThrow({ where: { stripeInvoiceId: "in_missing" } })).toMatchObject({ status: "paid", clientId, kind: "SUBSCRIPTION", amountPaidCents: 35000 });
    expect(await db.invoice.count({ where: { stripeInvoiceId: "in_onetime" } })).toBe(0);
    expect((await syncOpenInvoices(s)).updated).toBe(0);
  });
});
