import type Stripe from "stripe";
import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { getPaidMethod } from "@/stripe/deps";

/**
 * Fills in what Stripe charged to process payments that were recorded before the portal read the fee (or whose fee
 * wasn't available yet, e.g. a bank payment that was still settling). Read-only against Stripe, safe to run again;
 * a few at a time so the daily job stays quick.
 */
export async function fillStripeFees(limit = 50, stripe?: Stripe): Promise<{ checked: number; filled: number; failed: number }> {
  const api = stripe ?? getStripe();
  let checked = 0, filled = 0, failed = 0;
  const invoices = await db.invoice.findMany({
    where: { status: "paid", stripeFeeCents: null, paymentMethodType: { in: ["card", "us_bank_account", "link"] }, amountPaidCents: { gt: 0 } },
    orderBy: { paidAt: "desc" },
    take: limit,
    select: { id: true, stripeInvoiceId: true },
  });
  for (const row of invoices) {
    checked++;
    try {
      const m = await getPaidMethod(await api.invoices.retrieve(row.stripeInvoiceId), api);
      if (m?.feeCents != null) { await db.invoice.update({ where: { id: row.id }, data: { stripeFeeCents: m.feeCents } }); filled++; }
    } catch (e) {
      failed++;
      console.error(`[stripe-fees] ${row.stripeInvoiceId}:`, (e as Error).message);
    }
  }
  const batches = await db.aceBatch.findMany({ where: { paidVia: "STRIPE", stripeFeeCents: null, stripeInvoiceId: { not: null } }, take: Math.max(0, limit - checked), select: { id: true, stripeInvoiceId: true } });
  for (const b of batches) {
    checked++;
    try {
      const m = await getPaidMethod(await api.invoices.retrieve(b.stripeInvoiceId!), api);
      if (m?.feeCents != null) { await db.aceBatch.update({ where: { id: b.id }, data: { stripeFeeCents: m.feeCents } }); filled++; }
    } catch (e) {
      failed++;
      console.error(`[stripe-fees] batch ${b.id}:`, (e as Error).message);
    }
  }
  return { checked, filled, failed };
}
