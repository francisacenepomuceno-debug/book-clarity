import type Stripe from "stripe";
import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { upsertInvoiceFromStripe } from "@/stripe/handlers/invoice";
import { recordPaymentCommission } from "@/commissions/engine";
import { refreshClientStatus } from "@/stripe/clientStatusSync";
import { getPaidMethod } from "@/stripe/deps";
import { servicePeriodOf, subscriptionIdOf } from "@/stripe/lines";

const CATCH_UP_DAYS = 60;

/**
 * Daily safety net: the portal's open subscription bills are checked against Stripe, and any that Stripe already shows
 * as paid, void or uncollectible are brought up to date (e.g. a bill paid or marked paid in Stripe before the portal
 * heard about it). Paid ones also post their commission, exactly like a normal payment would. Open ones are also checked
 * for a bank payment Stripe is still processing, so the Commissions "Pending payments" list is right even if that webhook was missed.
 */
/** True when a payment on this invoice is still processing at Stripe (an ACH debit that hasn't cleared). */
async function isProcessingAtStripe(api: Stripe, invoiceId: string): Promise<boolean> {
  const payments = await api.invoicePayments.list({ invoice: invoiceId, expand: ["data.payment.payment_intent"], limit: 10 });
  return payments.data.some((p) => {
    const pi = p.payment.payment_intent;
    return typeof pi === "object" && !!pi && pi.status === "processing";
  });
}

export async function syncOpenInvoices(stripe?: Stripe): Promise<{ checked: number; updated: number; failed: number; pending: number }> {
  const api = stripe ?? getStripe();
  const open = await db.invoice.findMany({ where: { kind: "SUBSCRIPTION", status: "open" }, select: { id: true, stripeInvoiceId: true, clientId: true, processingSince: true } });
  let updated = 0;
  let pending = 0;
  let failed = 0;
  for (const row of open) {
    try {
      const live = await api.invoices.retrieve(row.stripeInvoiceId);
      if (live.status === "open") {
        // Still open at Stripe: note whether a bank payment is under way (the processing webhook may have been missed),
        // and drop a stale hold once it no longer is.
        const sp = servicePeriodOf(live);
        await db.invoice.update({ where: { id: row.id }, data: { servicePeriodStart: sp?.start ?? null, servicePeriodEnd: sp?.end ?? null } });
        const processing = await isProcessingAtStripe(api, row.stripeInvoiceId);
        if (processing) pending++;
        if (processing && !row.processingSince) await db.invoice.update({ where: { id: row.id }, data: { processingSince: new Date() } });
        if (!processing && row.processingSince) await db.invoice.update({ where: { id: row.id }, data: { processingSince: null } });
        continue;
      }
      const saved = await upsertInvoiceFromStripe(live);
      if (!saved || saved.status === "open") continue;
      updated++;
      if (saved.status === "paid") await recordPaymentCommission(saved.id);
      if (row.clientId) await refreshClientStatus(row.clientId);
    } catch (e) {
      failed++;
      console.error(`[invoice-sync] ${row.stripeInvoiceId}:`, (e as Error).message);
    }
  }

  // Recently paid bills the portal doesn't know are paid (including ones it never received).
  let checked = open.length;
  try {
    const since = Math.floor((Date.now() - CATCH_UP_DAYS * 86400_000) / 1000);
    for await (const inv of api.invoices.list({ status: "paid", created: { gte: since }, limit: 100 })) {
      if (!subscriptionIdOf(inv) || !inv.id) continue;
      checked++;
      try {
        const have = await db.invoice.findUnique({ where: { stripeInvoiceId: inv.id }, select: { status: true } });
        if (have?.status === "paid") continue;
        const paid = await getPaidMethod(inv, api).catch(() => null);
        const saved = await upsertInvoiceFromStripe(inv, { paid });
        if (!saved || saved.status !== "paid") continue;
        updated++;
        await recordPaymentCommission(saved.id);
        if (saved.clientId) await refreshClientStatus(saved.clientId);
      } catch (e) {
        failed++;
        console.error(`[invoice-sync] ${inv.id}:`, (e as Error).message);
      }
    }
  } catch (e) {
    failed++;
    console.error("[invoice-sync] listing paid invoices:", (e as Error).message);
  }
  return { checked, updated, failed, pending };
}
