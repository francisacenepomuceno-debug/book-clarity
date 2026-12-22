import type Stripe from "stripe";
import { db } from "@/lib/db";
import { isOnboardingLine, netLineAmount } from "@/stripe/lines";

export type PriorOnboardingFee = { invoiceId: string; paidAt: Date; amountCents: number };

/** True when every payment on the invoice was refunded in full. If Stripe can't say, it isn't treated as refunded. */
async function fullyRefunded(stripe: Stripe, inv: Stripe.Invoice): Promise<boolean> {
  try {
    const payments = await stripe.invoicePayments.list({ invoice: inv.id!, status: "paid", expand: ["data.payment.payment_intent.latest_charge", "data.payment.charge"] });
    const charges = payments.data
      .map((p) => {
        const pi = p.payment.payment_intent;
        return typeof pi === "object" && pi ? (pi.latest_charge as Stripe.Charge | null) : (p.payment.charge as Stripe.Charge | null);
      })
      .filter((c): c is Stripe.Charge => !!c && typeof c === "object");
    return charges.length > 0 && charges.every((c) => c.amount_refunded >= c.amount);
  } catch {
    return false;
  }
}

/**
 * An onboarding fee this Stripe customer already paid that the portal doesn't know about (an invoice sent by hand, or
 * paid before they were in the portal): a paid invoice with an "onboarding fee" line, not refunded in full. Skips this
 * onboarding's own invoice, invoices tagged for another onboarding, and invoices another onboarding already counted
 * (one Stripe customer can be shared by several companies).
 */
export async function findPaidOnboardingFee(stripe: Stripe, customerId: string, onboardingId: string): Promise<PriorOnboardingFee | null> {
  const list = await stripe.invoices.list({ customer: customerId, status: "paid", limit: 100 });
  for (const inv of list.data) {
    if (inv.metadata?.onboardingId) continue; // the portal's own onboarding invoice (this one or another company's)
    const amountCents = (inv.lines?.data ?? []).filter(isOnboardingLine).reduce((n, l) => n + netLineAmount(l), 0);
    if (amountCents <= 0 || (inv.amount_paid ?? 0) <= 0) continue;
    if (await db.onboarding.findFirst({ where: { feeInvoiceId: inv.id!, NOT: { id: onboardingId } }, select: { id: true } })) continue;
    if (await fullyRefunded(stripe, inv)) continue;
    const paid = inv.status_transitions?.paid_at;
    return { invoiceId: inv.id!, paidAt: paid ? new Date(paid * 1000) : new Date(), amountCents };
  }
  return null;
}
