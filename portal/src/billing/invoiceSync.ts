import type Stripe from "stripe";
import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { upsertInvoiceFromStripe } from "@/stripe/handlers/invoice";
import { recordPaymentCommission } from "@/commissions/engine";
import { refreshClientStatus } from "@/stripe/clientStatusSync";

/**
 * Daily safety net: the portal's open subscription bills are checked against Stripe, and any that Stripe already shows
 * as paid, void or uncollectible are brought up to date (e.g. a bill paid or marked paid in Stripe before the portal
 * heard about it). Paid ones also post their commission, exactly like a normal payment would.
 */
export async function syncOpenInvoices(stripe?: Stripe): Promise<{ checked: number; updated: number; failed: number }> {
  const open = await db.invoice.findMany({ where: { kind: "SUBSCRIPTION", status: "open" }, select: { id: true, stripeInvoiceId: true, clientId: true } });
  if (!open.length) return { checked: 0, updated: 0, failed: 0 };
  const api = stripe ?? getStripe();
  let updated = 0;
  let failed = 0;
  for (const row of open) {
    try {
      const live = await api.invoices.retrieve(row.stripeInvoiceId);
      if (live.status === "open") continue;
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
  return { checked: open.length, updated, failed };
}
