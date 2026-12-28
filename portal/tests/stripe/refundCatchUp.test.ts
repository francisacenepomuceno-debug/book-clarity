import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { handleStripeEvent } from "@/stripe/webhook";
import { defaultWebhookDeps } from "@/stripe/deps";
import { catchUpRefunds } from "@/stripe/refundCatchUp";
import { resetDb } from "../helpers/db";
import { event, invoice, ts } from "./fixtures";

const payStripe = vi.hoisted(() => ({
  invoicePayments: {
    list: async (p: { payment?: unknown }) =>
      p.payment
        ? { data: [{ invoice: "in_1" }] }
        : { data: [{ payment: { payment_intent: { latest_charge: { id: "ch_1", payment_method_details: { type: "us_bank_account" } } } } }] },
  },
}));
vi.mock("@/stripe/client", () => ({ getStripe: () => payStripe }));

const NOW = new Date("2026-12-28T15:00:00Z");
const refund = { id: "re_1", amount: 80000, charge: "ch_1", status: "succeeded", metadata: {} };
const chargeObj = { id: "ch_1", object: "charge", customer: "cus_1", payment_intent: "pi_1", amount: 80000, amount_refunded: 80000 };

function fakeStripe(refunds: unknown[]) {
  return {
    refunds: { list: vi.fn(() => (async function* () { for (const r of refunds) yield r; })()) },
    charges: { retrieve: vi.fn(async () => chargeObj) },
  } as unknown as Stripe;
}

beforeEach(async () => {
  await resetDb();
  const c = await db.client.create({ data: { name: "Acme", stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1", status: "CURRENT" } });
  const jose = await db.executive.create({ data: { name: "Jose" } });
  await db.commissionShare.create({ data: { clientId: c.id, executiveId: jose.id, rateBp: 1000, effectiveFrom: new Date("2026-01-01"), createdById: "u" } });
  const paid = invoice({ status: "paid", amount_paid: 80000, total: 80000, status_transitions: { paid_at: ts("2026-12-24") } });
  await handleStripeEvent(event("invoice.paid", paid), defaultWebhookDeps({ getInvoiceIdForCharge: async () => "in_1" }));
});

describe("catch up refunds the portal missed", () => {
  it("records a refund the live notification missed and takes the commission back, once", async () => {
    const deps = defaultWebhookDeps({ getInvoiceIdForCharge: async () => "in_1", listRefunds: async () => [refund as never] });
    expect((await db.commissionEntry.findMany()).map((e) => e.amountCents)).toEqual([8000]);
    const r = await catchUpRefunds({ stripe: fakeStripe([refund]), deps, now: NOW });
    expect(r).toEqual({ charges: 1, refunds: 1 });
    expect((await db.commissionEntry.findMany({ orderBy: { createdAt: "asc" } })).map((e) => e.amountCents)).toEqual([8000, -8000]);
    expect((await db.invoice.findUniqueOrThrow({ where: { stripeInvoiceId: "in_1" } })).seenRefundIds).toEqual(["re_1"]);
    // Running it again changes nothing.
    await catchUpRefunds({ stripe: fakeStripe([refund]), deps, now: NOW });
    expect(await db.commissionEntry.count()).toBe(2);
  });

  it("ignores failed refunds and does nothing when there are none", async () => {
    const deps = defaultWebhookDeps({ getInvoiceIdForCharge: async () => "in_1", listRefunds: async () => [] });
    expect(await catchUpRefunds({ stripe: fakeStripe([{ ...refund, status: "failed" }]), deps, now: NOW })).toEqual({ charges: 0, refunds: 1 });
    expect(await db.commissionEntry.count()).toBe(1);
  });
});
