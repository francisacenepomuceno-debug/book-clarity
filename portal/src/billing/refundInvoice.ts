import type Stripe from "stripe";
import { db } from "@/lib/db";
import { getStripe } from "@/stripe/client";
import { ForbiddenError, requirePermission } from "@/auth/permissions";
import { writeAudit } from "@/audit/log";
import { idOf } from "@/stripe/lines";
import { formatUsd } from "@/lib/money";
import { packagePaidCents } from "@/domain/commission";
import type { ActionResult } from "@/billing/discounts";

const FORBIDDEN = { ok: false as const, error: "Only the Super Admin and Owners can refund a payment." };

export type RefundDone = { refundId: string; amountCents: number };

/**
 * Refunds a paid bill in full (or what is left of it after earlier refunds) to the card or bank account that paid it.
 * The money moves in Stripe; Stripe's `charge.refunded` news then reaches the portal like any refund made in the
 * Stripe dashboard, which updates the bill's refunded total, claws back the package share of commission and writes the
 * refund into Reports. Nothing else is changed here, and the subscription is not cancelled.
 */
export async function refundInvoiceNow(
  stripeInvoiceId: string,
  actorId: string | null,
  stripe: Stripe = getStripe(),
  opts: { keepFee?: boolean } = {},
): Promise<ActionResult<RefundDone>> {
  const inv = await db.invoice.findUnique({ where: { stripeInvoiceId }, include: { client: true } });
  if (!inv?.client) return { ok: false, error: "Invoice not found." };
  const client = inv.client;
  try {
    const live = await stripe.invoices.retrieve(stripeInvoiceId);
    if (live.status !== "paid" || live.amount_paid <= 0) return { ok: false, error: `Stripe shows this bill as ${live.status}, with nothing paid to refund.` };
    if (client.stripeCustomerId && idOf(live.customer as string | { id: string } | null) !== client.stripeCustomerId) return { ok: false, error: "This bill belongs to a different Stripe customer." };

    const payments = await stripe.invoicePayments.list({ invoice: stripeInvoiceId, limit: 10 });
    const pi = payments.data.map((p) => (p.payment.type === "payment_intent" ? idOf(p.payment.payment_intent as string | { id: string } | null) : null)).find(Boolean);
    if (!pi) return { ok: false, error: "This bill was not paid by card or bank through Stripe (it may have been marked paid outside Stripe), so there is nothing to refund here." };
    const intent = await stripe.paymentIntents.retrieve(pi, { expand: ["latest_charge"] });
    const charge = intent.latest_charge as Stripe.Charge | null;
    if (!charge || typeof charge === "string" || !charge.paid) return { ok: false, error: "No completed payment was found for this bill." };
    if (charge.disputed) return { ok: false, error: "This payment is under a chargeback, so it can't be refunded. Respond to the dispute in Stripe." };
    const left = charge.amount - charge.amount_refunded;
    if (left <= 0) return { ok: false, error: "This payment has already been refunded in full." };
    // "Refund without the card fee": everything paid except the 3% card fee, which Book Clarity keeps.
    let amount = left;
    const meta: Record<string, string> = { bc_refund: "1", bc_invoice: stripeInvoiceId };
    if (opts.keepFee) {
      if (inv.cardFeeCents <= 0) return { ok: false, error: "This bill has no card fee, so use Refund in full." };
      if (charge.amount_refunded > 0) return { ok: false, error: "Part of this payment was already refunded, so the amount to leave out can't be worked out. Use Refund in full for what is left." };
      amount = left - inv.cardFeeCents;
      if (amount <= 0) return { ok: false, error: "There is nothing left to refund after the card fee." };
      // The whole package amount goes back, so all of its commission is taken back (not a proportional slice).
      meta.bc_package_cents = String(packagePaidCents(inv));
      meta.bc_fee_kept = String(inv.cardFeeCents);
    }

    // One refund per charge and amount already refunded: a double click or a retry can't refund twice.
    const refund = await stripe.refunds.create(
      { charge: charge.id, amount, reason: "requested_by_customer", metadata: meta },
      { idempotencyKey: `bc-refund-${charge.id}-${charge.amount_refunded}${opts.keepFee ? "-nofee" : ""}` },
    );
    await writeAudit({ actorId, action: "invoice_refunded", entity: "Client", entityId: client.id, after: { invoiceId: stripeInvoiceId, refundId: refund.id, amount: formatUsd(refund.amount), status: refund.status, ...(opts.keepFee ? { feeKept: formatUsd(inv.cardFeeCents) } : {}) } });
    return { ok: true, refundId: refund.id, amountCents: refund.amount };
  } catch (e) {
    await writeAudit({ actorId, action: "invoice_refund_failed", entity: "Client", entityId: client.id, after: { invoiceId: stripeInvoiceId, error: (e as Error).message } });
    return { ok: false, error: `Stripe couldn't refund it: ${(e as Error).message}` };
  }
}

export async function refundInvoice(stripeInvoiceId: string, opts: { keepFee?: boolean } = {}): Promise<ActionResult<RefundDone>> {
  try {
    const actor = await requirePermission("clients.cancel");
    return await refundInvoiceNow(stripeInvoiceId, actor.id, undefined, opts);
  } catch (e) {
    if (e instanceof ForbiddenError) return FORBIDDEN;
    throw e;
  }
}
