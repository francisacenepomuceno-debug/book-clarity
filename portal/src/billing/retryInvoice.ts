import type Stripe from "stripe";
import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { idOf } from "@/stripe/lines";
import { formatUsd } from "@/lib/money";
import type { ActionResult } from "@/billing/discounts";

const FORBIDDEN = { ok: false as const, error: "Only the Super Admin and Owners can charge a client's saved payment method." };

/** "paid": Stripe took the money now. "processing": a bank payment is under way and clears in a few days. */
export type RetryDone = { outcome: "paid" | "processing"; amountCents: number };

/**
 * Charges an unpaid monthly bill again with the customer's saved autopay method (what Stripe's "Collect payment"
 * does), even if the subscription behind it was cancelled. Nothing else changes here: when the payment succeeds, Stripe
 * sends the usual notices and the portal records it, posts commission and issues the receipt exactly as for any
 * payment. A bank payment shows as pending until it clears (and can still bounce).
 */
export async function retryInvoiceNow(invoiceRowId: string, actorId: string | null, stripe: Stripe = getStripe()): Promise<ActionResult<RetryDone>> {
  const inv = await db.invoice.findUnique({ where: { id: invoiceRowId }, include: { client: true } });
  if (!inv?.client) return { ok: false, error: "Invoice not found." };
  const client = inv.client;
  if (inv.kind !== "SUBSCRIPTION") return { ok: false, error: "Only monthly bills can be retried from here." };
  if (inv.status !== "open") return { ok: false, error: "This bill isn't unpaid any more." };
  if (inv.processingSince) return { ok: false, error: "A bank payment for this bill is already on its way." };
  if (!client.stripeCustomerId) return { ok: false, error: "This client has no Stripe customer." };

  try {
    const live = await stripe.invoices.retrieve(inv.stripeInvoiceId);
    if (live.status !== "open") return { ok: false, error: `Stripe shows this bill as ${live.status}, so there is nothing to charge.` };
    if (idOf(live.customer as string | { id: string } | null) !== client.stripeCustomerId) return { ok: false, error: "This bill belongs to a different Stripe customer." };
    const cus = (await stripe.customers.retrieve(client.stripeCustomerId)) as Stripe.Customer | Stripe.DeletedCustomer;
    if (cus.deleted) return { ok: false, error: "This Stripe customer was deleted." };
    const pm = idOf(cus.invoice_settings?.default_payment_method as string | Stripe.PaymentMethod | null);
    if (!pm) return { ok: false, error: "This customer has no saved payment method. Send the payment reminder so they can add one, then retry." };

    const stamp = Math.floor(Date.now() / 60_000);
    const paid = await stripe.invoices.pay(live.id!, { payment_method: pm, off_session: true }, { idempotencyKey: `bc-retry-pay-${live.id}-${stamp}` });
    const outcome = paid.status === "paid" ? "paid" : "processing";
    await writeAudit({ actorId, action: "invoice_retry_charged", entity: "Client", entityId: client.id, after: { invoiceId: live.id, amount: formatUsd(live.amount_remaining), outcome } });
    return { ok: true, outcome, amountCents: live.amount_remaining };
  } catch (e) {
    await writeAudit({ actorId, action: "invoice_retry_failed", entity: "Client", entityId: client.id, after: { invoiceId: inv.stripeInvoiceId, error: (e as Error).message } });
    return { ok: false, error: `Stripe couldn't collect it: ${(e as Error).message}` };
  }
}

export async function retryInvoice(invoiceRowId: string): Promise<ActionResult<RetryDone>> {
  try {
    const actor = await requirePermission("clients.cancel");
    return await retryInvoiceNow(invoiceRowId, actor.id);
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
}
