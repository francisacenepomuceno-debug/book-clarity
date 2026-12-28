import type Stripe from "stripe";
import { getStripe } from "@/stripe/client";
import type { WebhookDeps } from "@/stripe/webhook";
import type { PaidMethod } from "@/stripe/handlers/invoice";
import { applyCardFeeToDraft, reconcileCardFee } from "@/stripe/handlers/cardFee";
import { recordPaymentCommission, recordRefundClawback } from "@/commissions/engine";
import { db } from "@/lib/db";
import { methodLabel } from "@/receipts/lines";
import { feeMethodType } from "@/domain/cardFee";
import { issueReceipt } from "@/receipts/issue";
import { chargeWithFee } from "@/stripe/expand";

function methodFromCharge(ch: Stripe.Charge | null | undefined): PaidMethod | null {
  const d = ch?.payment_method_details;
  if (!ch || !d) return null;
  const bt = ch.balance_transaction;
  const feeCents = bt && typeof bt === "object" ? bt.fee : null;
  const funding = d.type === "card" ? d.card?.funding ?? "unknown" : null;
  const type = feeMethodType(d.type, d.type === "card" ? d.card : null) ?? d.type;
  const label = methodLabel({ type, funding, brand: d.type === "card" ? d.card?.brand : null, last4: d.type === "card" ? d.card?.last4 : d.type === "us_bank_account" ? d.us_bank_account?.last4 : null });
  const pmId = typeof ch.payment_method === "string" ? ch.payment_method : null;
  return { type, funding, chargeId: ch.id, paymentMethodId: pmId, feeCents, label };
}

/** Finds the successful charge behind a paid invoice (invoice payments → payment intent → latest charge). */
export async function getPaidMethod(inv: Stripe.Invoice, stripe: Stripe = getStripe()): Promise<PaidMethod | null> {
  const payments = await stripe.invoicePayments.list({
    invoice: inv.id!,
    status: "paid",
    expand: ["data.payment.payment_intent.latest_charge", "data.payment.charge"],
  });
  for (const p of payments.data) {
    const pi = p.payment.payment_intent;
    const charge = typeof pi === "object" && pi ? (pi.latest_charge as Stripe.Charge | null) : (p.payment.charge as Stripe.Charge | null);
    const m = methodFromCharge(await chargeWithFee(typeof charge === "object" ? charge : null, stripe));
    if (m) return m;
  }
  return null; // paid out of band, or by credit balance
}

export async function getPaymentMethodFunding(pmId: string, stripe: Stripe = getStripe()): Promise<string | null> {
  const pm = await stripe.paymentMethods.retrieve(pmId);
  return pm.type === "card" ? pm.card?.funding ?? "unknown" : pm.type;
}

/** The Stripe invoice a payment intent paid, via the invoice payment that references it (null if none). */
async function invoiceIdForPaymentIntent(pi: string, stripe: Stripe): Promise<string | null> {
  const res = await stripe.invoicePayments.list({ payment: { type: "payment_intent", payment_intent: pi }, limit: 1 });
  const inv = res.data[0]?.invoice;
  return typeof inv === "string" ? inv : inv?.id ?? null;
}

/** The invoice a charge paid, via the invoice payment that references its payment intent. */
export async function getInvoiceIdForCharge(charge: Stripe.Charge, stripe: Stripe = getStripe()): Promise<string | null> {
  const pi = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
  return pi ? invoiceIdForPaymentIntent(pi, stripe) : null;
}

/** The invoice a disputed payment was for. A dispute names its payment intent; if not, its charge is looked up. */
export async function getInvoiceIdForDispute(dispute: Stripe.Dispute, stripe: Stripe = getStripe()): Promise<string | null> {
  let pi = typeof dispute.payment_intent === "string" ? dispute.payment_intent : dispute.payment_intent?.id;
  if (!pi && dispute.charge) {
    const charge = typeof dispute.charge === "string" ? await stripe.charges.retrieve(dispute.charge) : dispute.charge;
    pi = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
  }
  return pi ? invoiceIdForPaymentIntent(pi, stripe) : null;
}

export function defaultWebhookDeps(over: Partial<WebhookDeps> = {}): WebhookDeps {
  return {
    getPaidMethod: (inv) => getPaidMethod(inv),
    getPaymentMethodFunding: (id) => getPaymentMethodFunding(id),
    onInvoiceCreated: async (inv) => {
      await applyCardFeeToDraft(inv, getStripe());
    },
    onInvoicePaid: async (inv, paid) => {
      // Commission first: it is idempotent and must not be skipped if the fee reconcile throws (Stripe retries).
      const row = await db.invoice.findUnique({ where: { stripeInvoiceId: inv.id! }, select: { id: true } });
      if (row) await recordPaymentCommission(row.id);
      const fee = await reconcileCardFee(inv, paid, getStripe());
      // The client's receipt (email + PDF in Drive). Once per invoice, so Stripe retrying this event can't send it twice.
      if (row) await issueReceipt(row.id, { stripeInvoice: inv, paid, feeRefunded: fee === "refunded", sendEmail: true });
    },
    getInvoiceIdForCharge: (charge) => getInvoiceIdForCharge(charge),
    getInvoiceIdForDispute: (dispute) => getInvoiceIdForDispute(dispute),
    getInvoiceIdForPaymentIntent: async (pi) => {
      const res = await getStripe().invoicePayments.list({ payment: { type: "payment_intent", payment_intent: pi }, limit: 1 });
      const inv = res.data[0]?.invoice;
      return typeof inv === "string" ? inv : inv?.id ?? null;
    },
    onAceSetupCompleted: async (session) => {
      const { onSetupCompleted } = await import("@/ace/continuation");
      await onSetupCompleted(session);
    },
    onUpcomingInvoice: async (inv) => {
      const { onUpcomingInvoice } = await import("@/notify/payments");
      await onUpcomingInvoice(inv);
    },
    onPaymentFailedNotice: async (rowId) => {
      const { onPaymentFailedNotice } = await import("@/notify/payments");
      await onPaymentFailedNotice(rowId);
    },
    onAceCardSetupCompleted: async (session) => {
      const { onAceCardSetupCompleted } = await import("@/ace/cardPay");
      await onAceCardSetupCompleted(session);
    },
    onOnboardingSetupSucceeded: async (si) => {
      const { onOnboardingSetupSucceeded } = await import("@/onboarding/payment");
      await onOnboardingSetupSucceeded(si);
    },
    onRetrySetupSucceeded: async (si) => {
      const { onRetrySetupSucceeded } = await import("@/notify/retryPayment");
      await onRetrySetupSucceeded(si);
    },
    onSubscriptionMethodSaved: async (si) => {
      const { onSubscriptionMethodSaved } = await import("@/notify/methodLink");
      await onSubscriptionMethodSaved(si);
    },
    onOnboardingFeePaid: async (inv) => {
      const { onOnboardingFeePaid } = await import("@/onboarding/payment");
      await onOnboardingFeePaid(inv);
    },
    onOnboardingFeeFailed: async (inv) => {
      const { onOnboardingFeeFailed } = await import("@/onboarding/payment");
      await onOnboardingFeeFailed(inv);
    },
    onSubscriptionInvoicePaid: async (clientId) => {
      const { resumeIfPaidUp } = await import("@/billing/suspension");
      await resumeIfPaidUp(clientId);
    },
    onAceBatchPaid: async (inv) => {
      const { onBatchInvoicePaid } = await import("@/ace/batches");
      await onBatchInvoicePaid(inv);
    },
    listRefunds: async (charge) => (await getStripe().refunds.list({ charge: charge.id, limit: 100 })).data,
    onRefund: async (invoiceRowId, refund) => {
      await recordRefundClawback(invoiceRowId, { refundKey: refund.refundKey, packageCents: refund.packageCents });
    },
    ...over,
  };
}
